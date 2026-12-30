import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const shot = (page, name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
const localTime = (ms) => {
  const d = new Date(Date.now() + ms);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const HOUR = 60 * 60 * 1000;

test('a visitor starts a rush and sees that no seat was sold twice', async ({ page }) => {
  test.setTimeout(75_000);
  await page.goto('/');
  await page.getByRole('link', { name: 'Watch a crowd fight for 100 seats' }).click();
  await page.getByRole('button', { name: 'Start the rush' }).click();
  await expect(page.getByRole('img', { name: /^Seat map: \d+ of 100 seats available/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^(1,000|200) buyers, 100 seats$/ })).toBeVisible();
  await page.waitForTimeout(3000);
  await shot(page, 'rush-live');
  await expect(page.getByRole('heading', { name: 'No seat was sold twice.' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/^100 of 100 seats sold/)).toBeVisible();
  await shot(page, 'rush-done');
});

test('an organizer turns on a waiting room, a buyer waits, books, and the dashboard shows it', async ({ page, browser }) => {
  const title = `Rush Night ${randomUUID().slice(0, 6)}`;
  await page.goto('/login');
  await page.getByLabel('Email').fill('organizer@example.com');
  await page.getByLabel('Password').fill('e2e-local-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('link', { name: 'Your events' }).click();
  await page.getByRole('link', { name: 'Create event' }).click();
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('Venue').fill('Main Hall');
  await page.getByLabel('Event starts').fill(localTime(72 * HOUR));
  await page.getByLabel('Sales open').fill(localTime(-HOUR));
  await page.getByLabel('Use a waiting room').check();
  await page.getByRole('button', { name: 'Save and add seats' }).click();
  await page.getByRole('button', { name: /Save seat/ }).click();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('heading', { name: 'Sales' })).toBeVisible();
  const eventId = page.url().split('/').pop();

  const buyer = await (await browser.newContext()).newPage();
  await buyer.goto('/signup');
  await buyer.getByLabel('Name').fill('Line Buyer');
  await buyer.getByLabel('Email').fill(`${randomUUID()}@example.com`);
  await buyer.getByLabel('Password').fill('a long password');
  await buyer.getByRole('button', { name: 'Create account' }).click();
  await expect(buyer.getByRole('button', { name: 'Sign out' })).toBeVisible();

  // The first answer says "wait", as it would in a real rush. The next ones are real.
  let asked = 0;
  await buyer.route('**/queue', (route) => {
    asked += 1;
    return asked === 1 ? route.fulfill({ json: { state: 'waiting', position: 128, total: 400, saleOpen: true } }) : route.continue();
  });
  await buyer.goto(`/events/${eventId}`);
  await expect(buyer.getByRole('checkbox')).toHaveCount(0); // seats are only a picture for now
  await buyer.getByRole('button', { name: 'Join the line' }).click();
  await expect(buyer.getByText('128', { exact: true })).toBeVisible();
  await shot(buyer, 'line');
  await expect(buyer.getByText('It is your turn.')).toBeVisible();
  await buyer.reload(); // must not lose the turn
  await expect(buyer.getByText('It is your turn.')).toBeVisible();
  await buyer.getByRole('checkbox').first().click();
  await buyer.getByRole('button', { name: 'Hold seats for 8 minutes' }).click();
  await buyer.getByRole('button', { name: /^Pay/ }).click();
  await buyer.getByRole('button', { name: /in test mode$/ }).click();
  await expect(buyer.getByText('These seats are yours.')).toBeVisible();

  await expect(page.getByText('1 order', { exact: true })).toBeVisible({ timeout: 10_000 });
  await shot(page, 'dashboard');
});
