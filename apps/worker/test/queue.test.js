// Uses the real local containers: ElasticMQ for the queue, Mailpit for email.
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { S3Client } from '@aws-sdk/client-s3';
import { CreateQueueCommand, DeleteQueueCommand, GetQueueAttributesCommand, SQSClient } from '@aws-sdk/client-sqs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMailer } from '../../api/src/mailer.js';
import { createQueue } from '../../api/src/queue.js';
import { createLocalStorage, createS3Storage } from '../../api/src/storage.js';
import { startConsumer } from '../src/consumer.js';

const endpoint = 'http://localhost:9324';
const credentials = { accessKeyId: 'local', secretAccessKey: 'local' };
const sqs = new SQSClient({ endpoint, region: 'local', credentials });
const name = `test-${randomUUID()}`;
let url;
let deadUrl;
let queue;

beforeAll(async () => {
  deadUrl = (await sqs.send(new CreateQueueCommand({ QueueName: `${name}-dead` }))).QueueUrl;
  const { Attributes } = await sqs.send(new GetQueueAttributesCommand({ QueueUrl: deadUrl, AttributeNames: ['QueueArn'] }));
  url = (await sqs.send(new CreateQueueCommand({
    QueueName: name,
    Attributes: {
      VisibilityTimeout: '1',
      RedrivePolicy: JSON.stringify({ deadLetterTargetArn: Attributes.QueueArn, maxReceiveCount: 2 }),
    },
  }))).QueueUrl;
  queue = createQueue({ url, region: 'local', endpoint });
});
afterAll(async () => {
  queue.close();
  for (const q of [url, deadUrl]) await sqs.send(new DeleteQueueCommand({ QueueUrl: q }));
  sqs.destroy();
});

describe('the real queue', () => {
  it('handles good messages, retries a bad one, then moves it to the dead-letter queue', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const empty = { query: async () => ({ rows: [] }), release: () => {} };
    const processed = [];
    const deps = {
      queue,
      pool: { connect: async () => empty, query: async (text, [id]) => { processed.push(id); return { rows: [] }; } },
      provider: { name: 'fake' },
    };
    const accepted = await queue.send([
      { id: '1', body: JSON.stringify({ topic: 'payment.check', payload: { orderId: 'good' } }), delaySeconds: 0 },
      { id: '2', body: JSON.stringify({ topic: 'nobody.handles.this', payload: {} }), delaySeconds: 0 },
      { id: '3', body: JSON.stringify({ topic: 'payment.check', payload: { orderId: 'later' } }), delaySeconds: 2 },
    ]);
    expect(accepted.sort()).toEqual(['1', '2', '3']);

    const consumer = startConsumer(deps);
    const dead = createQueue({ url: deadUrl, region: 'local', endpoint });
    // ElasticMQ does not wake a poll that was already waiting here, so look before receiving.
    await vi.waitFor(async () => {
      const { Attributes } = await sqs.send(new GetQueueAttributesCommand({ QueueUrl: deadUrl, AttributeNames: ['ApproximateNumberOfMessages'] }));
      expect(Attributes.ApproximateNumberOfMessages).toBe('1');
    }, { timeout: 10_000, interval: 200 });
    const [message] = await dead.receive();
    expect(JSON.parse(message.body).topic).toBe('nobody.handles.this');
    await vi.waitFor(() => expect(processed).toEqual(['good', 'later']), 5000);
    const started = Date.now();
    await consumer.stop(); // must not wait for the 20-second poll
    expect(Date.now() - started).toBeLessThan(2000);
    dead.close();
    expect(errors.mock.calls.filter(([m]) => m.startsWith('Message')).length).toBe(2);
    errors.mockRestore();
  });
});

describe('email', () => {
  it('reaches the mail server with its attachment, and a name cannot add recipients', async () => {
    const mailer = createMailer({ smtpUrl: 'smtp://localhost:1025', from: 'EventSphere <t@eventsphere.test>' });
    const address = `${randomUUID()}@example.com`;
    await mailer.send({
      to: { name: 'Eve, other@example.com', address },
      subject: 'Tickets', text: 'Hello', attachments: [{ filename: 'tickets.pdf', content: Buffer.from('%PDF-') }],
    });
    mailer.close();
    const found = await (await fetch(`http://localhost:8025/api/v1/search?query=to:${address}`)).json();
    expect(found.messages).toHaveLength(1);
    expect(found.messages[0]).toMatchObject({ Attachments: 1, To: [{ Address: address }] });
    await fetch('http://localhost:8025/api/v1/messages', {
      method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ IDs: [found.messages[0].ID] }),
    });
  });
});

describe('ticket files', () => {
  it('are saved and read back locally', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'tickets-'));
    const storage = createLocalStorage(folder);
    expect(await storage.download('a.pdf')).toBeNull();
    await storage.put('a.pdf', Buffer.from('x'));
    expect((await storage.download('a.pdf')).data.toString()).toBe('x');
    await rm(folder, { recursive: true });
  });

  it('get a one-minute private link on S3', async () => {
    const client = new S3Client({ region: 'ap-southeast-1', credentials });
    const link = new URL((await createS3Storage({ bucket: 'my-tickets', client }).download('o.pdf', 'tickets.pdf')).url);
    expect(link.hostname).toBe('my-tickets.s3.ap-southeast-1.amazonaws.com');
    expect(link.pathname).toBe('/o.pdf');
    expect(link.searchParams.get('X-Amz-Expires')).toBe('60');
    expect(link.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });
});
