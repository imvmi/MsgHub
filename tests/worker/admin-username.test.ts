import { env } from 'cloudflare:workers';
import { createExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../../worker';

const origin = 'https://push.example.com';
const call = (path: string, init: RequestInit, overrides: Partial<typeof env>) =>
  worker.fetch(
    new Request(origin + path, init),
    { ...env, ...overrides },
    createExecutionContext(),
  );
const login = {
  method: 'POST',
  headers: { Origin: origin, 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: env.ADMIN_PASSWORD }),
};

describe('ADMIN_USERNAME dashboard variable', () => {
  it('blocks super administrator login and push when unset or invalid', async () => {
    for (const value of ['', '  ', 'bad name!']) {
      expect((await call('/api/session', login, { ADMIN_USERNAME: value })).status).toBe(401);
      expect(
        (
          await call(
            '/push/admin',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ description: 'x' }),
            },
            { ADMIN_USERNAME: value },
          )
        ).status,
      ).toBe(404);
    }
  });
  it('accepts the configured name', async () => {
    const response = await call('/api/session', login, { ADMIN_USERNAME: 'admin' });
    expect(response.status).toBe(200);
    expect((await response.json<{ data: { totp_required: boolean } }>()).data.totp_required).toBe(
      true,
    );
  });
});
