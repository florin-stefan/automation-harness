import { test, expect, signIn } from '../../fixtures/profile';

test('PROFILE-01 persists a saved name in a fresh session', async ({ page, account, browser, baseURL }) => {
  await signIn(page.request, account);
  await page.goto('/');
  await page.getByRole('button', { name: 'Edit profile' }).click();
  const name = page.getByLabel('Display name');
  await expect(name).toHaveValue('Before');
  await name.fill('After');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText('Saved');
  const fresh = await browser.newContext({ baseURL });
  try {
    await signIn(fresh.request, account);
    const reader = await fresh.newPage();
    await reader.goto('/');
    await reader.getByRole('button', { name: 'Edit profile' }).click();
    await expect(reader.getByLabel('Display name'), 'PROFILE-01 persisted display name').toHaveValue('After');
  } finally { await fresh.close(); }
});
