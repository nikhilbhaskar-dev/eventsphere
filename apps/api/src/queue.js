import {
  DeleteMessageBatchCommand,
  ReceiveMessageCommand,
  SendMessageBatchCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';

/**
 * SQS, or ElasticMQ when an endpoint is given.
 * @param {{ url: string, region: string, endpoint?: string }} options
 */
export function createQueue({ url, region, endpoint }) {
  const client = new SQSClient({
    region,
    ...(endpoint && { endpoint, credentials: { accessKeyId: 'local', secretAccessKey: 'local' } }),
  });
  return {
    async send(messages) {
      const result = await client.send(
        new SendMessageBatchCommand({
          QueueUrl: url,
          Entries: messages.map((m) => ({ Id: m.id, MessageBody: m.body, DelaySeconds: m.delaySeconds })),
        }),
        // The relay holds a transaction open meanwhile, so do not wait long.
        { abortSignal: AbortSignal.timeout(5000) },
      );
      return (result.Successful ?? []).map((m) => m.Id);
    },
    /** Waits up to 20 seconds for messages. Used only by the local worker. */
    async receive(abortSignal) {
      const result = await client.send(
        new ReceiveMessageCommand({ QueueUrl: url, MaxNumberOfMessages: 10, WaitTimeSeconds: 20 }),
        { abortSignal },
      );
      return (result.Messages ?? []).map((m) => ({ id: m.MessageId, body: m.Body, receipt: m.ReceiptHandle }));
    },
    async remove(messages) {
      if (messages.length === 0) return;
      await client.send(
        new DeleteMessageBatchCommand({
          QueueUrl: url,
          Entries: messages.map((m, i) => ({ Id: String(i), ReceiptHandle: m.receipt })),
        }),
      );
    },
    close: () => client.destroy(),
  };
}
