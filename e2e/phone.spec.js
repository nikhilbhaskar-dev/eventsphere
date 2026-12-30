import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 375, height: 760 } });

test('seats are big enough to tap on a phone, and only the map scrolls sideways', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: /Convocation Hall/ }).click();
  const seat = page.getByRole('checkbox', { name: /^Balcony, row F, seat 24\./ });
  await seat.click();
  await expect(seat).toBeChecked();
  const box = await seat.boundingBox();
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});
