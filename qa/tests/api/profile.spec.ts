import { test, expect, signIn } from '../../fixtures/profile';

test('PROFILE-01 accepts and persists the 40-character boundary', async ({ request, account }) => {
  await signIn(request, account);
  const name = 'a'.repeat(40);
  expect((await request.put('/api/profile', { data: { name } })).status()).toBe(200);
  expect(await (await request.get('/api/profile')).json()).toEqual({ name });
});

test('PROFILE-01 rejects invalid names and preserves the record', async ({ request, account }) => {
  await signIn(request, account);
  for (const name of ['', 'x'.repeat(41)]) {
    expect((await request.put('/api/profile', { data: { name } })).status()).toBe(422);
    expect(await (await request.get('/api/profile')).json()).toEqual({ name: 'Before' });
  }
});

test('PROFILE-01 requires a session for writes', async ({ request, account }) => {
  expect((await request.put('/api/profile', { data: { name: 'After' } })).status()).toBe(401);
  await signIn(request, account);
  expect(await (await request.get('/api/profile')).json()).toEqual({ name: 'Before' });
});
