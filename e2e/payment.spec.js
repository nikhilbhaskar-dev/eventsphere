import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

/** Signs up, holds one Balcony seat and lands on the order page. */
async function holdSeat(page, row) {
  await page.goto('/signup');
  await page.getByLabel('Name').fill('Test Buyer');
  await page.getByLabel('Email').fill(`${randomUUID()}@example.com`);
  await page.getByLabel('Password').fill('a long password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('link', { name: /Convocation Hall/ }).click();
  await page.getByRole('checkbox', { name: new RegExp(`^Balcony, row ${row}, seat 1\\.`) }).click();
  await page.getByRole('button', { name: 'Hold seats for 8 minutes' }).click();
  await expect(page.getByRole('timer')).toBeVisible();
}

test('pay, then cancel for a full refund', async ({ page }) => {
  await holdSeat(page, 'A');
  await page.getByRole('button', { name: 'Pay ₹799', exact: true }).click();
  await page.getByRole('button', { name: 'Pay ₹799 in test mode' }).click();
  await expect(page.getByText('These seats are yours.')).toBeVisible();

  await page.getByRole('button', { name: 'Cancel order' }).click();
  await page.getByRole('button', { name: 'Cancel order' }).click();
  await expect(page.getByText('The full amount has been refunded.')).toBeVisible();
  await page.getByRole('link', { name: 'Back to the event' }).click();
  await expect(page.getByRole('checkbox', { name: /^Balcony, row A, seat 1\./ })).toHaveAccessibleName(/available$/);
});

test('closing the payment window keeps the seats and allows another try', async ({ page }) => {
  await holdSeat(page, 'B');
  await page.getByRole('button', { name: 'Pay ₹799', exact: true }).click();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('timer')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Pay ₹799', exact: true }).click();
  await page.getByRole('button', { name: 'Pay ₹799 in test mode' }).click();
  await expect(page.getByText('These seats are yours.')).toBeVisible();
});

test('opens Razorpay with the right order, and sends its answer to the server', async ({ page }) => {
  await holdSeat(page, 'C');
  // Stands in for Razorpay's own script, so the test needs no account and no network.
  await page.route('https://checkout.razorpay.com/**', (route) => route.fulfill({
    contentType: 'text/javascript',
    body: `window.Razorpay = function (options) {
      window.razorpayOptions = JSON.parse(JSON.stringify(options));
      this.open = () => options.handler({ razorpay_payment_id: 'pay_1', razorpay_signature: 'sig_1' });
    };`,
  }));
  await page.route('**/checkout', (route) => route.fulfill({
    json: { checkout: { provider: 'razorpay', keyId: 'rzp_test_x', providerOrderId: 'order_9', amountPaise: 79900, currency: 'INR' } },
  }));
  const verify = page.waitForRequest('**/verify-payment');
  await page.getByRole('button', { name: 'Pay ₹799', exact: true }).click();
  expect((await verify).postDataJSON()).toEqual({ paymentId: 'pay_1', signature: 'sig_1' });
  const options = await page.evaluate(() => window.razorpayOptions);
  expect(options).toMatchObject({ key: 'rzp_test_x', order_id: 'order_9', amount: 79900, currency: 'INR' });
  expect(options.timeout).toBeLessThanOrEqual(480);
  // The server does not know this payment, so it must refuse it.
  await expect(page.getByRole('alert')).toHaveText('This payment could not be verified');
});
