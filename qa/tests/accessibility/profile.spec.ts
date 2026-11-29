import AxeBuilder from '@axe-core/playwright';
import { test, expect, signIn } from '../../fixtures/profile';

test('PROFILE-01 meets accessibility rules in the profile and editor', async ({ page, account }, info) => {
  await signIn(page.request, account);
  await page.goto('/');
  const edit = page.getByRole('button', { name: 'Edit profile' });
  await expect(edit).toBeEnabled();
  for (const state of ['profile', 'editor']) {
    if (state === 'editor') {
      await edit.click();
      await expect(page.getByRole('dialog')).toBeVisible();
    }
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
    const findings = violations.flatMap(rule => rule.nodes.map(node => ({
      rule: rule.id, impact: rule.impact, target: node.target
    })));
    await info.attach('axe-' + state, {
      body: JSON.stringify(findings, null, 2), contentType: 'application/json'
    });
    expect(findings, 'Accessibility findings in ' + state).toEqual([]);
  }
});

test('PROFILE-01 keyboard traversal and focus restoration', async ({ page, account }) => {
  await signIn(page.request, account);
  await page.goto('/');
  const edit = page.getByRole('button', { name: 'Edit profile' });
  await expect(edit).toBeEnabled();
  await page.keyboard.press('Tab');
  await expect(edit).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Display name')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Save' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(edit, 'Escape restores focus to Edit profile').toBeFocused();
});
