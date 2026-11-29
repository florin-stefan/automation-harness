import { test, expect, signIn } from '../../fixtures/profile';

test('PROFILE-01 populated editor layout', async ({ page, account }) => {
  await signIn(page.request, account);
  await page.goto('/');
  await page.getByRole('button', { name: 'Edit profile' }).click();
  await expect(page.getByLabel('Display name')).toHaveValue('Before');
  await expect(page.getByRole('dialog')).toHaveScreenshot('profile-editor.png', {
    animations: 'disabled', caret: 'hide', maxDiffPixels: 0, threshold: 0
  });
});
