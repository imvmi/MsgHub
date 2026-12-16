import { env } from 'cloudflare:workers';
import { SELF } from 'cloudflare:test';
import { expect } from 'vitest';

export async function request(
  path: string,
  body?: unknown,
  token = env.ADMIN_PASSWORD,
  method = body === undefined ? 'GET' : 'POST',
) {
  return SELF.fetch(`https://push.example.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

export async function saveChannel(
  name: string,
  type: string,
  config: unknown = {},
  token?: string,
) {
  const response = await request(
    `/api/channel?name=${encodeURIComponent(name)}`,
    { type, config, ...(token ? { token } : {}) },
    env.ADMIN_PASSWORD,
    'PUT',
  );
  expect(response.status, await response.clone().text()).toBe(200);
}

export async function push(body: unknown) {
  const response = await request(
    '/push/admin',
    body,
    'test-push-token-00000000000000000000000000000',
  );
  expect(response.status).toBe(200);
  return response.json<{ success: boolean; uuid: string; status: number }>();
}
