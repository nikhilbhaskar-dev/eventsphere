import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const seat = (page, row, number, section = 'Stalls') =>
  page.getByRole('checkbox', { name: new RegExp(`^${section}, row ${row}, seat ${number}\\.`) });

async function signUp(page) {
  await page.goto('/signup');
  await page.getByLabel('Name').fill('Test Buyer');
  await page.getByLabel('Email').fill(`${randomUUID()}@example.com`);
  await page.getByLabel('Password').fill('a long password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}
const openEvent = (page) => page.getByRole('link', { name: /Convocation Hall/ }).click();

test('choose seats, sign in, hold them, then release them', async ({ page }) => {
  await page.goto('/');
  await openEvent(page);
  await seat(page, 'A', 1).click();
  await seat(page, 'A', 2).click();
  await expect(page.getByText('2 seats, ₹2,998')).toBeVisible();

  // The choice must survive creating an account on the way.
  await page.getByRole('button', { name: 'Sign in to hold seats' }).click();
  await page.getByRole('main').getByRole('link', { name: 'Create account' }).click();
  await page.getByLabel('Name').fill('Test Buyer');
  await page.getByLabel('Email').fill(`${randomUUID()}@example.com`);
  await page.getByLabel('Password').fill('a long password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('2 seats, ₹2,998')).toBeVisible();

  await page.getByRole('button', { name: 'Hold seats for 8 minutes' }).click();
  await expect(page.getByRole('timer')).toHaveText(/^7:5\d$|^8:00$/);
  await expect(page.getByText('Stalls, row A, seat 2')).toBeVisible();

  await page.getByRole('button', { name: 'Release seats' }).click();
  await expect(page.getByText('You released these seats.')).toBeVisible();
  await page.getByRole('link', { name: 'Back to the event' }).click();
  await expect(seat(page, 'A', 1)).toHaveAccessibleName(/available$/);
});

test('a buyer sees the seat they wanted get taken', async ({ browser }) => {
  const [first, second] = await Promise.all([browser.newPage(), browser.newPage()]);
  await Promise.all([signUp(first), signUp(second)]);
  await Promise.all([openEvent(first), openEvent(second)]);
  await seat(first, 'B', 5).click();
  await seat(second, 'B', 5).click();
  await first.getByRole('button', { name: 'Hold seats for 8 minutes' }).click();
  await expect(first.getByRole('timer')).toBeVisible();

  await expect(second.getByText('1 you chose was just taken.')).toBeVisible();
  await expect(seat(second, 'B', 5)).toHaveAttribute('aria-disabled', 'true');
  await expect(second.getByRole('button', { name: 'Hold seats for 8 minutes' })).toBeDisabled();
});

test('a lost reply does not hold the seats twice', async ({ page }) => {
  await signUp(page);
  await openEvent(page);
  const keys = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/holds')) keys.push(r.headers()['idempotency-key']);
  });
  // The first request reaches the server, but its answer never arrives.
  await page.route('**/holds', async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await seat(page, 'C', 3).click();
  await page.getByRole('button', { name: 'Hold seats for 8 minutes' }).click();
  await expect(page.getByRole('timer')).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);

  await page.getByRole('link', { name: 'Your orders' }).click();
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(1);
});

test('a sleeping server wakes up while the visitor waits', async ({ page }) => {
  let asleep = true;
  // What a free host answers until the server has started: a page that is not ours.
  await page.route('**/api/v1/**', (route) => (asleep ? route.fulfill({ status: 503, contentType: 'text/html', body: '<p>Starting</p>' }) : route.continue()));
  await page.goto('/');
  await expect(page.getByText(/^Waking up the server/)).toBeVisible({ timeout: 8000 });
  asleep = false;
  await expect(page.getByRole('link', { name: /Convocation Hall/ })).toBeVisible({ timeout: 8000 });
  await expect(page.getByText(/^Waking up the server/)).toBeHidden();
});

test('seats can be chosen with the keyboard alone', async ({ page }) => {
  await page.goto('/');
  await openEvent(page);
  await seat(page, 'D', 1).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect(seat(page, 'D', 2)).toBeChecked();
  await page.keyboard.press('ArrowDown'); // jumps the gap to the next section
  await page.keyboard.press('Enter');
  await expect(page.getByText('2 seats, ₹2,298')).toBeVisible();
  await expect(page.locator('.seat[tabindex="0"]')).toHaveCount(1);
});
