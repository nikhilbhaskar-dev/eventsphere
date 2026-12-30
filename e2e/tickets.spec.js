import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { chromium, expect, test } from '@playwright/test';
import QRCode from 'qrcode';

/** A one-frame video of a QR code, which Chromium shows as if it came from a camera. */
async function filmCode(text, path) {
  const { data, size } = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules;
  const [width, height, scale] = [640, 480, 8];
  const [left, top] = [(width - size * scale) >> 1, (height - size * scale) >> 1];
  const light = Buffer.alloc(width * height, 235);
  for (let y = 0; y < size * scale; y += 1) {
    for (let x = 0; x < size * scale; x += 1) {
      if (data[Math.floor(y / scale) * size + Math.floor(x / scale)]) light[(top + y) * width + left + x] = 16;
    }
  }
  const frame = Buffer.concat([Buffer.from('FRAME\n'), light, Buffer.alloc((width * height) / 2, 128)]);
  await writeFile(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420\n`), frame, frame]));
}

test('buy a ticket, get it by email, and scan it at the gate once', async ({ page, baseURL }, testInfo) => {
  const email = `${randomUUID()}@example.com`;
  await page.goto('/signup');
  await page.getByLabel('Name').fill('Asha Buyer');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('a long password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('link', { name: /Convocation Hall/ }).click();
  await page.getByRole('checkbox', { name: /^Balcony, row D, seat 1\./ }).click();
  await page.getByRole('button', { name: 'Hold seats for 8 minutes' }).click();
  await page.getByRole('button', { name: 'Pay ₹799', exact: true }).click();
  await page.getByRole('button', { name: 'Pay ₹799 in test mode' }).click();

  // Through the real queue and worker.
  await expect(page.getByRole('img', { name: 'QR code for Balcony, row D, seat 1' })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download PDF' }).click();
  expect((await download).suggestedFilename()).toBe('eventsphere-tickets.pdf');
  // One process on a free host sends no email.
  if (process.env.RUN_MODE !== 'single') await expect.poll(async () => {
    const res = await fetch(`http://localhost:8025/api/v1/search?query=to:${email}`);
    return (await res.json()).messages.map((m) => [m.Subject, m.Attachments]);
  }).toEqual([['Your tickets for Monsoon Strings', 1]]);

  const orderId = page.url().split('/').pop();
  const { tickets } = await (await page.request.get(`/api/v1/orders/${orderId}/tickets`)).json();
  const film = testInfo.outputPath('ticket.y4m');
  await filmCode(tickets[0].code, film);

  const camera = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${film}`],
  });
  const gate = await camera.newPage({ baseURL });
  await gate.goto('/login');
  await gate.getByLabel('Email').fill('organizer@example.com');
  await gate.getByLabel('Password').fill('e2e-local-password');
  await gate.getByRole('button', { name: 'Sign in' }).click();
  await gate.getByRole('link', { name: 'Check in' }).click();
  await gate.getByRole('link', { name: /Monsoon Strings/ }).click();
  await expect(gate.getByText('Let in', { exact: true })).toBeVisible();
  await expect(gate.getByText('Asha Buyer')).toBeVisible();
  if (process.env.SHOTS) await gate.screenshot({ path: `${process.env.SHOTS}/gate-in.png` });
  await gate.getByRole('button', { name: 'Scan next ticket' }).click();
  await expect(gate.getByText('Already used')).toBeVisible();
  if (process.env.SHOTS) await gate.screenshot({ path: `${process.env.SHOTS}/gate-used.png` });
  await camera.close();

  await expect(page.getByText(/^Used at/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel order' })).toBeHidden();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ticket.png`, fullPage: true });
});

test('the gate still works without a camera, by typing the code', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Email').fill('organizer@example.com');
  await page.getByLabel('Password').fill('e2e-local-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Check in' }).click();
  await page.getByRole('link', { name: /Monsoon Strings/ }).click();
  await expect(page.getByRole('alert')).toContainText('Type the code below');
  await page.getByLabel('Or type the code').fill('ES1.made-up');
  await page.getByRole('button', { name: 'Check' }).click();
  await expect(page.getByText('Not a ticket')).toBeVisible();
});
