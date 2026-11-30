import { test as base, expect, type APIRequestContext } from '@playwright/test';

export async function signIn(request: APIRequestContext, id: string) {
  expect((await request.post('/session', { data: { id } })).status()).toBe(200);
}

export const test = base.extend<{ account: string }>({
  account: async ({ request }, use) => {
    const key = process.env.QA_STAGING_PASSWORD;
    const options = key ? { headers: { 'X-QA-Fixture-Key': key } } : {};
    const seed = await request.post('/seed', options);
    expect(seed.status()).toBe(201);
    const { id } = await seed.json();
    try { await use(id); }
    finally { expect((await request.delete('/seed/' + id, options)).status()).toBe(200); }
  }
});
export { expect };
