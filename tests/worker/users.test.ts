import { env } from 'cloudflare:workers';
import { SELF } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import { request, saveChannel } from './helpers';
import { runDelivery } from '../../worker/delivery';
import { maintenance } from '../../worker/maintenance';
import { totpCode } from '../../worker/totp';

const origin = 'https://push.example.com',
  password = 'User-Password-123';
async function create(username: string, role = 'user') {
  const response = await request('/api/user', { username, display_name: username, password, role });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json<{ data: { id: string; username: string } }>()).data;
}
async function login(username: string, secret = password) {
  let response = await SELF.fetch(origin + '/api/session', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: secret }),
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = await response
    .clone()
    .json<{ data: { totp_required?: boolean; challenge?: string } }>();
  if (result.data.totp_required) {
    response = await SELF.fetch(origin + '/api/session', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        challenge: result.data.challenge,
        totp: await totpCode(env.ADMIN_TOTP_SECRET),
      }),
    });
    expect(response.status, await response.clone().text()).toBe(200);
  }
  return response.headers.get('Set-Cookie')!.split(';')[0]!;
}
async function call(
  cookie: string,
  path: string,
  body?: unknown,
  method = body === undefined ? 'GET' : 'POST',
) {
  return SELF.fetch(origin + path, {
    method,
    headers: {
      Cookie: cookie,
      Origin: origin,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function json(cookie: string, path: string, body?: unknown, method?: string) {
  const response = await call(cookie, path, body, method);
  expect(response.status, await response.clone().text()).toBe(200);
  return response.json<{ data: any; uuid: string; total: number }>();
}
async function ownChannel(cookie: string, name = '共同渠道') {
  await json(
    cookie,
    `/api/channel?name=${encodeURIComponent(name)}`,
    { type: 'none', config: {} },
    'PUT',
  );
}
async function pushToken(cookie: string) {
  return (await json(cookie, '/api/user/self/token', {})).data.token as string;
}

describe('user accounts and authorization', () => {
  it('creates password users, preserves owner login, and never returns password or token hashes', async () => {
    const alice = await create('alice');
    const cookie = await login('alice');
    const profile = await json(cookie, '/api/user/self');
    expect(profile.data).toMatchObject({
      id: alice.id,
      username: 'alice',
      role: 'user',
      has_password: true,
      has_push_token: false,
    });
    const session = await json(cookie, '/api/session');
    expect(session.data.username).toBe('alice');
    const list = await request('/api/user');
    const text = await list.text();
    expect(text).not.toContain('password_hash');
    expect(text).not.toContain('push_token_hash');
    expect(text).not.toContain(password);
    expect(JSON.parse(text).data).toHaveLength(2);
    expect((await request('/api/user', { username: 'alice', password })).status).toBe(409);
    expect((await request('/api/user', { username: env.ADMIN_USERNAME, password })).status).toBe(
      409,
    );
    expect((await request('/api/user', { username: 'bad/user', password })).status).toBe(400);
    expect((await request('/api/user', { username: 'short', password: '123' })).status).toBe(400);
    expect((await call(cookie, '/api/user')).status).toBe(403);
    expect(
      (await call(cookie, '/api/user', { username: 'evil', password, role: 'admin' })).status,
    ).toBe(403);
    expect((await request('/api/session')).status).toBe(200);
  });
  it('enforces administrator hierarchy and protects the current account and owner', async () => {
    const manager = await create('manager', 'admin'),
      peer = await create('peer', 'admin'),
      member = await create('member');
    const passwordStep = await SELF.fetch(origin + '/api/session', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'manager', password }),
    });
    expect(passwordStep.headers.get('Set-Cookie')).toContain('mp_session=');
    expect(await passwordStep.json()).toMatchObject({ data: { role: 'admin' } });
    const cookie = await login('manager');
    expect((await call(cookie, '/api/user')).status).toBe(200);
    expect((await call(cookie, '/api/user', { username: 'normal', password })).status).toBe(200);
    expect(
      (await call(cookie, '/api/user', { username: 'admin2', password, role: 'admin' })).status,
    ).toBe(403);
    for (const id of [manager.id, peer.id, 'owner']) {
      expect((await call(cookie, `/api/user/${id}`, { enabled: false }, 'PATCH')).status).toBe(403);
      expect((await call(cookie, `/api/user/${id}`, undefined, 'DELETE')).status).toBe(403);
    }
    expect((await call(cookie, `/api/user/${member.id}`, { role: 'admin' }, 'PATCH')).status).toBe(
      403,
    );
    expect(
      (await call(cookie, `/api/user/${member.id}`, { display_name: '改名' }, 'PATCH')).status,
    ).toBe(200);
    expect(
      (await request(`/api/user/${member.id}`, { role: 'admin' }, env.ADMIN_PASSWORD, 'PATCH'))
        .status,
    ).toBe(200);
    expect((await call(cookie, `/api/user/${member.id}`, { enabled: false }, 'PATCH')).status).toBe(
      403,
    );
  });
  it('revokes existing sessions after role changes, reset, disable/re-enable, and self password change', async () => {
    const alice = await create('alice');
    let cookie = await login('alice');
    await request(`/api/user/${alice.id}`, { role: 'admin' }, env.ADMIN_PASSWORD, 'PATCH');
    expect((await call(cookie, '/api/session')).status).toBe(401);
    cookie = await login('alice');
    await request(
      `/api/user/${alice.id}`,
      { password: 'Reset-Password-456' },
      env.ADMIN_PASSWORD,
      'PATCH',
    );
    expect((await call(cookie, '/api/channel')).status).toBe(401);
    cookie = await login('alice', 'Reset-Password-456');
    expect(
      (
        await call(
          cookie,
          '/api/user/self',
          { current_password: 'wrong', password: 'Self-Password-789' },
          'PUT',
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await call(
          cookie,
          '/api/user/self',
          { current_password: 'Reset-Password-456', password: 'Self-Password-789' },
          'PUT',
        )
      ).status,
    ).toBe(200);
    expect((await call(cookie, '/api/channel')).status).toBe(401);
    cookie = await login('alice', 'Self-Password-789');
    await request(`/api/user/${alice.id}`, { enabled: false }, env.ADMIN_PASSWORD, 'PATCH');
    expect((await call(cookie, '/api/channel')).status).toBe(401);
    await request(`/api/user/${alice.id}`, { enabled: true }, env.ADMIN_PASSWORD, 'PATCH');
    expect((await call(cookie, '/api/channel')).status).toBe(401);
    expect(await login('alice', 'Self-Password-789')).toContain('mp_session=');
  });
  it('lets the owner set a password without replacing ADMIN_PASSWORD', async () => {
    const adminCookie = await login(env.ADMIN_USERNAME, env.ADMIN_PASSWORD);
    expect((await json(adminCookie, '/api/session')).data).toMatchObject({
      id: 'owner',
      username: env.ADMIN_USERNAME,
      role: 'owner',
    });
    const wrong = await SELF.fetch(origin + '/api/session', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: env.ADMIN_USERNAME, password: 'wrong' }),
    });
    expect(wrong.status).toBe(401);
    const anotherName = await SELF.fetch(origin + '/api/session', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'someone-else', password: env.ADMIN_PASSWORD }),
    });
    expect(anotherName.status).toBe(401);
    expect(
      (
        await request(
          '/api/user/self',
          { password: 'Owner-Password-123' },
          env.ADMIN_PASSWORD,
          'PUT',
        )
      ).status,
    ).toBe(200);
    const cookie = await login(env.ADMIN_USERNAME, 'Owner-Password-123');
    expect((await json(cookie, '/api/session')).data.role).toBe('owner');
    expect((await request('/api/user')).status).toBe(200);
    expect(
      (await request('/api/user/owner', { enabled: false }, env.ADMIN_PASSWORD, 'PATCH')).status,
    ).toBe(403);
  });
});

describe('tenant data isolation', () => {
  it('isolates identical channel names, private configs, messages, statistics, and idempotency', async () => {
    const alice = await create('alice');
    await create('bob');
    const a = await login('alice'),
      b = await login('bob');
    await saveChannel('owner-secret', 'bark', { secret: 'private-device' });
    await ownChannel(a);
    await ownChannel(b);
    expect((await json(a, '/api/channel')).data.map((c: any) => c.name)).toEqual(['共同渠道']);
    expect((await call(a, '/api/channel?name=owner-secret')).status).toBe(404);
    expect(
      (await call(a, '/api/channel?name=owner-secret', { enabled: false }, 'PATCH')).status,
    ).toBe(404);
    expect((await call(a, '/api/channel?name=owner-secret', undefined, 'DELETE')).status).toBe(404);
    expect(
      (
        await call(
          a,
          '/api/channel?name=group',
          { type: 'group', config: { members: [{ channel: 'owner-secret' }] } },
          'PUT',
        )
      ).status,
    ).toBe(404);
    const send = (cookie: string) =>
      SELF.fetch(origin + '/api/send', {
        method: 'POST',
        headers: {
          Cookie: cookie,
          Origin: origin,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'shared-key',
        },
        body: JSON.stringify({ channel: '共同渠道', description: 'private' }),
      });
    const first = await (await send(a)).json<{ uuid: string }>(),
      repeat = await (await send(a)).json<{ uuid: string }>(),
      other = await (await send(b)).json<{ uuid: string }>();
    expect(first.uuid).toBe(repeat.uuid);
    expect(first.uuid).not.toBe(other.uuid);
    expect((await json(a, '/api/message')).data).toHaveLength(1);
    expect((await json(b, '/api/message')).data).toHaveLength(1);
    expect((await json(a, '/api/overview')).data.statuses).toEqual([{ status: 2, n: 1 }]);
    for (const [suffix, method, body] of [
      ['', 'GET', undefined],
      ['', 'DELETE', undefined],
      ['/retry', 'POST', {}],
      ['/share', 'POST', {}],
      ['/share', 'DELETE', undefined],
    ] as const)
      expect((await call(b, `/api/message/${first.uuid}${suffix}`, body, method)).status).toBe(404);
    expect((await call(b, `/api/message/status/${first.uuid}`)).status).toBe(404);
    expect((await request(`/api/message/${first.uuid}`)).status).toBe(404);
    const stored = await env.DB.prepare('SELECT owner_id FROM messages WHERE id=?')
      .bind(first.uuid)
      .first();
    expect(stored).toEqual({ owner_id: alice.id });
    // Updating one user's channel does not affect the other user's identical name.
    await json(
      a,
      `/api/channel?name=${encodeURIComponent('共同渠道')}`,
      { enabled: false },
      'PATCH',
    );
    expect(
      (await json(b, `/api/channel?name=${encodeURIComponent('共同渠道')}`)).data.enabled,
    ).toBe(true);
  });
  it('isolates user push tokens, channel tokens and status queries; rotation revokes old tokens', async () => {
    await create('alice');
    await create('bob');
    const a = await login('alice'),
      b = await login('bob');
    const token = await pushToken(a),
      bobToken = await pushToken(b);
    const result = await request('/push/alice', { description: 'hello' }, token);
    expect(result.status).toBe(200);
    const { uuid } = await result.json<{ uuid: string }>();
    expect((await request(`/api/message/status/${uuid}`, undefined, token)).status).toBe(200);
    for (const wrong of [
      bobToken,
      'test-push-token-00000000000000000000000000000',
      env.ADMIN_PASSWORD,
    ])
      expect((await request('/push/alice', { description: 'no' }, wrong)).status).toBe(401);
    expect((await request(`/api/message/status/${uuid}`, undefined, bobToken)).status).toBe(401);
    expect((await request('/api/channel', undefined, token)).status).toBe(401);
    const channelToken = 'channel-specific-000000000000000000000000';
    await json(
      a,
      '/api/channel?name=own',
      { type: 'none', config: {}, token: channelToken },
      'PUT',
    );
    expect(
      (await request('/push/alice', { channel: 'own', description: 'allowed' }, channelToken))
        .status,
    ).toBe(200);
    await json(b, '/api/channel?name=own', { type: 'none', config: {} }, 'PUT');
    expect(
      (await request('/push/bob', { channel: 'own', description: 'no' }, channelToken)).status,
    ).toBe(401);
    const fresh = await pushToken(a);
    expect(fresh).not.toBe(token);
    expect((await request('/push/alice', { description: 'no' }, token)).status).toBe(401);
  });
  it('isolates Webhooks and shares and blocks disabled users even for queued deliveries', async () => {
    const alice = await create('alice');
    await create('bob');
    const a = await login('alice'),
      b = await login('bob');
    await ownChannel(a, 'saved');
    const hook = (
      await json(a, '/api/webhook', {
        name: 'hook',
        channel: 'saved',
        auth_required: true,
        extract_rule: { text: 'message' },
        construct_rule: { content: '$text' },
      })
    ).data;
    expect((await json(b, '/api/webhook')).data).toEqual([]);
    for (const [suffix, method, body] of [
      ['', 'PATCH', { enabled: false }],
      [
        '',
        'PUT',
        { name: 'bad', channel: 'none', extract_rule: {}, construct_rule: { content: 'bad' } },
      ],
      ['', 'DELETE', undefined],
      ['/rotate', 'POST', {}],
    ] as const)
      expect((await call(b, `/api/webhook/${hook.id}${suffix}`, body, method)).status).toBe(404);
    const queued = await request(`/webhook/${hook.id}`, { message: 'hello' }, hook.token);
    expect(queued.status).toBe(200);
    const { uuid } = await queued.json<{ uuid: string }>();
    const share = (await json(a, `/api/message/${uuid}/share`, {})).data.path.split('/').pop();
    expect((await SELF.fetch(origin + `/api/shared/${share}`)).status).toBe(200);
    const token = await pushToken(a);
    await request(`/api/user/${alice.id}`, { enabled: false }, env.ADMIN_PASSWORD, 'PATCH');
    expect((await request('/push/alice', { description: 'blocked' }, token)).status).toBe(404);
    expect((await request(`/webhook/${hook.id}`, { message: 'blocked' }, hook.token)).status).toBe(
      403,
    );
    expect((await SELF.fetch(origin + `/api/shared/${share}`)).status).toBe(404);
    expect(
      (await request(`/api/user/${alice.id}`, undefined, env.ADMIN_PASSWORD, 'DELETE')).status,
    ).toBe(409);
    const delivery = await env.DB.prepare('SELECT id FROM deliveries WHERE message_id=?')
      .bind(uuid)
      .first<{ id: string }>();
    await runDelivery(env, delivery!.id);
    expect(
      await env.DB.prepare('SELECT status FROM deliveries WHERE id=?').bind(delivery!.id).first(),
    ).toEqual({ status: 'failed' });
    expect(
      (await request(`/api/user/${alice.id}`, undefined, env.ADMIN_PASSWORD, 'DELETE')).status,
    ).toBe(200);
    expect(
      await env.DB.prepare('SELECT id FROM messages WHERE id=?').bind(uuid).first(),
    ).toBeNull();
    expect(
      await env.DB.prepare('SELECT id FROM webhooks WHERE id=?').bind(hook.id).first(),
    ).toBeNull();
  });
  it('applies retention only to the configuring user', async () => {
    await create('alice');
    await create('bob');
    const a = await login('alice'),
      b = await login('bob');
    const first = await json(a, '/api/send', { description: 'old alice' }),
      second = await json(b, '/api/send', { description: 'old bob' });
    await env.DB.prepare('UPDATE messages SET created_at=?')
      .bind(Math.floor(Date.now() / 1000) - 30 * 86400)
      .run();
    await json(a, '/api/settings', { retention_days: 7 }, 'PUT');
    await maintenance(env);
    expect((await call(a, `/api/message/${first.uuid}`)).status).toBe(404);
    expect((await call(b, `/api/message/${second.uuid}`)).status).toBe(200);
    expect((await json(b, '/api/settings')).data.retention_days).toBe(0);
  });
});

describe('optional UI-managed push authentication', () => {
  it('defaults new accounts to no push token while keeping management and message status private', async () => {
    await create('openuser');
    const cookie = await login('openuser');
    expect((await json(cookie, '/api/user/self')).data).toMatchObject({
      push_auth_required: false,
      has_push_token: false,
    });
    const response = await request('/push/openuser', { description: 'default open' }, '');
    expect(response.status).toBe(200);
    const { uuid } = await response.json<{ uuid: string }>();
    expect((await request(`/api/message/status/${uuid}`, undefined, '')).status).toBe(401);
    expect((await request('/api/channel', undefined, '')).status).toBe(401);
    await json(cookie, '/api/user/self/push-auth', { enabled: true, token: 'my-ui-token' }, 'PUT');
    expect((await request('/push/openuser', { description: 'blocked' }, '')).status).toBe(401);
    expect((await request('/push/openuser', { description: 'blocked' }, 'wrong')).status).toBe(401);
    expect(
      (await request('/push/openuser', { description: 'allowed' }, 'my-ui-token')).status,
    ).toBe(200);
    await json(cookie, '/api/user/self/push-auth', { enabled: true }, 'PUT');
    expect(
      (await request('/push/openuser', { description: 'preserved' }, 'my-ui-token')).status,
    ).toBe(200);
    await json(cookie, '/api/user/self/push-auth', { enabled: false }, 'PUT');
    expect((await request('/push/openuser', { description: 'open again' }, '')).status).toBe(200);
    expect((await json(cookie, '/api/user/self')).data).toMatchObject({
      push_auth_required: false,
      has_push_token: false,
    });
    expect(
      (await call(cookie, '/api/user/self/push-auth', { enabled: 'false' }, 'PUT')).status,
    ).toBe(400);
  });
  it('lets the owner configure, rotate and disable tokens without deployment secrets, preserving channel auth', async () => {
    const update = (body: unknown) =>
      request('/api/user/self/push-auth', body, env.ADMIN_PASSWORD, 'PUT');
    expect((await update({ enabled: false })).status).toBe(200);
    expect((await request('/push/admin', { description: 'no environment token' }, '')).status).toBe(
      200,
    );
    const created = await (await update({ enabled: true })).json<{ data: { token: string } }>();
    expect(created.data.token).toBeTruthy();
    expect((await request('/push/admin', { description: 'blocked' }, '')).status).toBe(401);
    const rotated = await (
      await request('/api/user/self/token', {})
    ).json<{ data: { token: string } }>();
    expect(
      (await request('/push/admin', { description: 'old token' }, created.data.token)).status,
    ).toBe(401);
    expect(
      (await request('/push/admin', { description: 'new token' }, rotated.data.token)).status,
    ).toBe(200);
    await update({ enabled: false });
    const channelToken = 'channel-token-00000000000000000000000000000';
    await saveChannel('protected', 'none', {}, channelToken);
    expect(
      (await request('/push/admin', { channel: 'protected', description: 'blocked' }, '')).status,
    ).toBe(401);
    expect(
      (await request('/push/admin', { channel: 'protected', description: 'allowed' }, channelToken))
        .status,
    ).toBe(200);
    expect(
      await env.DB.prepare(
        "SELECT push_auth_required,push_token_hash FROM users WHERE id='owner'",
      ).first(),
    ).toEqual({ push_auth_required: 0, push_token_hash: null });
  });
});

describe('default push channel', () => {
  it('is configured per user in settings and used when channel is omitted', async () => {
    expect(
      (
        await (
          await request('/api/settings', undefined, env.ADMIN_PASSWORD)
        ).json<{ data: { default_channel: string } }>()
      ).data.default_channel,
    ).toBe('none');
    expect(
      (await request('/api/settings', { default_channel: 'missing' }, env.ADMIN_PASSWORD, 'PUT'))
        .status,
    ).toBe(404);
    await saveChannel('primary', 'none');
    expect(
      (await request('/api/settings', { default_channel: 'primary' }, env.ADMIN_PASSWORD, 'PUT'))
        .status,
    ).toBe(200);
    const settings = await (
      await request('/api/settings', undefined, env.ADMIN_PASSWORD)
    ).json<{ data: { default_channel: string; retention_days: number } }>();
    expect(settings.data).toEqual({ default_channel: 'primary', retention_days: 0 });
    const sent = await (
      await request(
        '/push/admin',
        { description: 'uses default' },
        'test-push-token-00000000000000000000000000000',
      )
    ).json<{ uuid: string }>();
    expect(
      await env.DB.prepare('SELECT channel FROM messages WHERE id=?')
        .bind(sent.uuid)
        .first('channel'),
    ).toBe('primary');
    expect(
      (await request('/api/channel?name=primary', undefined, env.ADMIN_PASSWORD, 'DELETE')).status,
    ).toBe(409);
    expect(
      (await request('/api/settings', { retention_days: 3 }, env.ADMIN_PASSWORD, 'PUT')).status,
    ).toBe(200);
    expect(
      (
        await (
          await request('/api/settings', undefined, env.ADMIN_PASSWORD)
        ).json<{ data: { default_channel: string } }>()
      ).data.default_channel,
    ).toBe('primary');
  });
});
