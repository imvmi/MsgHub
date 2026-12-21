import { env } from 'cloudflare:workers';
import { SELF, createExecutionContext } from 'cloudflare:test';
import { describe, it, expect, vi } from 'vitest';
import worker from '../../worker';
import { createMessage, runDelivery } from '../../worker/delivery';
import { getChannel } from '../../worker/channels/config';
import { maintenance } from '../../worker/maintenance';
import { constructMessage, validateRules } from '../../worker/webhook';
import { totpCode } from '../../worker/totp';
import { request, push, saveChannel } from './helpers';
import type { PushPayload } from '../../worker/types';

const origin = 'https://push.example.com';
const payload: PushPayload = {
  title: 'test',
  description: 'hello',
  content: '',
  to: '',
  url: '',
  render_mode: 'markdown',
};
async function login() {
  const first = await SELF.fetch(origin + '/api/session', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD }),
  });
  expect(first.status).toBe(200);
  expect(first.headers.get('Set-Cookie')).toBeNull();
  const { data } = await first.json<{ data: { totp_required: boolean; challenge: string } }>();
  expect(data.totp_required).toBe(true);
  const response = await SELF.fetch(origin + '/api/session', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      challenge: data.challenge,
      totp: await totpCode(env.ADMIN_TOTP_SECRET),
    }),
  });
  expect(response.status).toBe(200);
  return response.headers.get('Set-Cookie')!;
}

describe('browser sessions', () => {
  it('requires a one-time TOTP challenge for the owner and rejects replay', async () => {
    const first = await SELF.fetch(origin + '/api/session', {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD }),
    });
    expect(first.status).toBe(200);
    expect(first.headers.get('Set-Cookie')).toBeNull();
    const { data } = await first.json<{
      data: { totp_required: boolean; challenge: string; expires_in: number };
    }>();
    expect(data).toMatchObject({ totp_required: true, expires_in: 300 });
    expect(data.challenge).not.toContain(env.ADMIN_TOTP_SECRET);
    const attempt = (totp: string) =>
      SELF.fetch(origin + '/api/session', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ challenge: data.challenge, totp }),
      });
    expect((await attempt('000000')).status).toBe(401);
    const accepted = await attempt(await totpCode(env.ADMIN_TOTP_SECRET));
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get('Set-Cookie')).toContain('mp_session=');
    expect((await attempt(await totpCode(env.ADMIN_TOTP_SECRET))).status).toBe(401);
  });
  it('fails closed when the owner TOTP secret is absent or malformed', async () => {
    const request = (secret: string) =>
      worker.fetch(
        new Request(origin + '/api/session', {
          method: 'POST',
          headers: { Origin: origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD }),
        }),
        { ...env, ADMIN_TOTP_SECRET: secret },
        createExecutionContext(),
      );
    for (const secret of ['', 'invalid!']) expect((await request(secret)).status).toBe(503);
  });
  it('creates hashed HttpOnly sessions, authorizes the browser, and revokes on logout', async () => {
    const cookie = await login();
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Strict');
    const session = cookie.split(';')[0]!;
    expect(
      (await SELF.fetch(origin + '/api/channel', { headers: { Cookie: session } })).status,
    ).toBe(200);
    const rows = await env.DB.prepare('SELECT token_hash FROM sessions').all<{
      token_hash: string;
    }>();
    expect(session).not.toContain(rows.results[0]!.token_hash);
    expect(
      (
        await SELF.fetch(origin + '/api/session', {
          method: 'DELETE',
          headers: { Origin: origin, Cookie: session },
        })
      ).status,
    ).toBe(200);
    expect(
      (await SELF.fetch(origin + '/api/channel', { headers: { Cookie: session } })).status,
    ).toBe(401);
  });
  it('rejects cross-origin mutations, missing Origin on cookie writes, and login CSRF', async () => {
    const cookie = (await login()).split(';')[0]!;
    const attempts: Record<string, string>[] = [
      { Cookie: cookie },
      { Cookie: cookie, Origin: 'https://evil.example' },
    ];
    for (const headers of attempts) {
      const response = await SELF.fetch(origin + '/api/settings', {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: '{"retention_days":1}',
      });
      expect(response.status).toBe(403);
    }
    const response = await SELF.fetch(origin + '/api/session', {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD }),
    });
    expect(response.status).toBe(403);
    expect(
      (await request('/api/settings', { retention_days: 1 }, env.ADMIN_PASSWORD, 'PUT')).status,
    ).toBe(200);
  });
  it('expires sessions and invalidates old sessions after admin token rotation', async () => {
    const cookie = (await login()).split(';')[0]!;
    const rotated = await worker.fetch(
      new Request(origin + '/api/channel', { headers: { Cookie: cookie } }),
      { ...env, ADMIN_PASSWORD: 'another-secret-000000000000000000000000000000' },
      createExecutionContext(),
    );
    expect(rotated.status).toBe(401);
    await env.DB.prepare('UPDATE sessions SET expires_at=0').run();
    expect(
      (await SELF.fetch(origin + '/api/channel', { headers: { Cookie: cookie } })).status,
    ).toBe(401);
  });
  it('rate limits failed login attempts', async () => {
    for (let n = 0; n < 11; n++) {
      const response = await SELF.fetch(origin + '/api/session', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: '{"token":"wrong"}',
      });
      expect(response.status).toBe(n === 10 ? 429 : 401);
    }
  });
});

describe('management operations', () => {
  it('keeps secret fields while editing safe fields and returns stored credentials for editing', async () => {
    await saveChannel('phone', 'bark', { url: 'https://api.day.app', secret: 'device-private' });
    const read = await request('/api/channel?name=phone');
    const text = await read.text();
    expect(JSON.parse(text).data).toMatchObject({
      url: 'https://api.day.app',
      secret: 'device-private',
    });
    const result = await request(
      '/api/channel?name=phone',
      { type: 'bark', preserve_secrets: true, config: { url: '', secret: '' }, enabled: false },
      env.ADMIN_PASSWORD,
      'PUT',
    );
    expect(result.status).toBe(200);
    expect(await getChannel(env, 'phone')).toMatchObject({
      enabled: false,
      config: { secret: 'device-private', url: 'https://api.day.app' },
    });
    expect(
      (
        await request(
          '/api/channel?name=phone',
          { type: 'telegram', preserve_secrets: true, config: {} },
          env.ADMIN_PASSWORD,
          'PUT',
        )
      ).status,
    ).toBe(400);
  });
  it('searches literal wildcards and filters statuses and channels', async () => {
    await push({ title: '50% finished', description: 'status' });
    await push({ title: '50 percent', description: 'other' });
    const search = await (
      await request('/api/message?q=%25&status=2')
    ).json<{ data: { title: string }[]; total: number }>();
    expect(search.total).toBe(1);
    expect(search.data[0]!.title).toBe('50% finished');
    expect((await (await request('/api/message?status=3')).json<{ total: number }>()).total).toBe(
      0,
    );
    const byChannel = async (name: string) =>
      (await (await request(`/api/message?channel=${name}`)).json<{ total: number }>()).total;
    expect(await byChannel('none')).toBe(2);
    expect(await byChannel('elsewhere')).toBe(0);
  });
  it('requires explicit sharing and revokes or expires public links', async () => {
    const created = await push({ title: 'private title', description: 'private body' });
    expect((await request(`/api/message/${created.uuid}`, undefined, '')).status).toBe(401);
    const share = await (
      await request(`/api/message/${created.uuid}/share`, { hours: 1 })
    ).json<{ data: { path: string } }>();
    const token = share.data.path.split('/').pop()!;
    const publicRead = () => SELF.fetch(origin + `/api/shared/${token}`);
    const publicData = await (await publicRead()).json<{ data: Record<string, unknown> }>();
    expect(publicData.data).toMatchObject({ title: 'private title', description: 'private body' });
    expect(publicData.data).not.toHaveProperty('deliveries');
    await env.DB.prepare('UPDATE shares SET expires_at=0').run();
    expect((await publicRead()).status).toBe(404);
    const renewed = await (
      await request(`/api/message/${created.uuid}/share`, {})
    ).json<{ data: { path: string } }>();
    await request(`/api/message/${created.uuid}/share`, undefined, env.ADMIN_PASSWORD, 'DELETE');
    expect(
      (await SELF.fetch(origin + `/api/shared/${renewed.data.path.split('/').pop()}`)).status,
    ).toBe(404);
  });
  it('deletes only completed messages and protects referenced channels', async () => {
    await saveChannel('saved', 'none');
    await saveChannel('team', 'group', { members: [{ channel: 'saved' }] });
    expect(
      (await request('/api/channel?name=saved', undefined, env.ADMIN_PASSWORD, 'DELETE')).status,
    ).toBe(409);
    expect(
      (await request('/api/channel?name=team', undefined, env.ADMIN_PASSWORD, 'DELETE')).status,
    ).toBe(200);
    const pending = await createMessage(env, payload, 'saved', true, [
      { channel: 'saved', to: '' },
    ]);
    expect(
      (await request(`/api/message/${pending.id}`, undefined, env.ADMIN_PASSWORD, 'DELETE')).status,
    ).toBe(409);
    expect(
      (await request('/api/channel?name=saved', undefined, env.ADMIN_PASSWORD, 'DELETE')).status,
    ).toBe(409);
    await runDelivery(env, pending.deliveryIds[0]!);
    expect(
      (await request('/api/channel?name=saved', undefined, env.ADMIN_PASSWORD, 'DELETE')).status,
    ).toBe(200);
    expect(
      (await request(`/api/message/${pending.id}`, undefined, env.ADMIN_PASSWORD, 'DELETE')).status,
    ).toBe(200);
    expect(
      await env.DB.prepare('SELECT id FROM deliveries WHERE message_id=?').bind(pending.id).first(),
    ).toBeNull();
  });
  it('batch deletes completed messages atomically and rejects pending or invalid selections', async () => {
    const first = await push({ title: 'batch one', description: 'done' }),
      second = await push({ title: 'batch two', description: 'done' });
    const deleted = await request(
      '/api/message',
      { ids: [first.uuid, second.uuid] },
      env.ADMIN_PASSWORD,
      'DELETE',
    );
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toMatchObject({ success: true, data: { deleted: 2 } });
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM messages').first<{ n: number }>())?.n,
    ).toBe(0);

    const completed = await push({ title: 'keep completed', description: 'done' });
    const pending = await createMessage(env, payload, 'none', true, [{ channel: 'none', to: '' }]);
    expect(
      (
        await request(
          '/api/message',
          { ids: [completed.uuid, pending.id] },
          env.ADMIN_PASSWORD,
          'DELETE',
        )
      ).status,
    ).toBe(409);
    expect(
      await env.DB.prepare('SELECT id FROM messages WHERE id=?').bind(completed.uuid).first(),
    ).toEqual({ id: completed.uuid });
    expect(
      (
        await request(
          '/api/message',
          { ids: [completed.uuid, 'missing'] },
          env.ADMIN_PASSWORD,
          'DELETE',
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await request(
          '/api/message',
          { ids: [completed.uuid, completed.uuid] },
          env.ADMIN_PASSWORD,
          'DELETE',
        )
      ).status,
    ).toBe(400);
  });
  it('requeues every failed item and preserves successful group members', async () => {
    const message = await createMessage(env, payload, 'none', true, [
      { channel: 'none', to: '1' },
      { channel: 'none', to: '2' },
      { channel: 'none', to: '3' },
    ]);
    await env.DB.prepare("UPDATE deliveries SET status='failed',attempts=4 WHERE message_id=?")
      .bind(message.id)
      .run();
    await env.DB.prepare("UPDATE deliveries SET status='sent' WHERE id=?")
      .bind(message.deliveryIds[0])
      .run();
    await env.DB.prepare('UPDATE messages SET status=3 WHERE id=?').bind(message.id).run();
    vi.spyOn(env.DELIVERY_QUEUE, 'sendBatch').mockResolvedValue({
      metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
    });
    const response = await request(`/api/message/${message.id}/retry`, {});
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ retried: 2 });
    const rows = await env.DB.prepare('SELECT status,attempts FROM deliveries WHERE message_id=?')
      .bind(message.id)
      .all<{ status: string; attempts: number }>();
    expect(rows.results.filter((r) => r.status === 'pending')).toHaveLength(2);
    expect(rows.results.filter((r) => r.status === 'sent')).toHaveLength(1);
    expect((await request(`/api/message/${message.id}/retry`, {})).status).toBe(409);
  });
});

describe('idempotency, webhooks and retention', () => {
  it('atomically deduplicates concurrent requests and rejects changed content', async () => {
    const req = (description: string) =>
      SELF.fetch(origin + '/push/admin', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${'test-push-token-00000000000000000000000000000'}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'request-1',
        },
        body: JSON.stringify({ description }),
      });
    const [a, b] = await Promise.all([req('same'), req('same')]);
    const first = await a.json<{ uuid: string }>(),
      second = await b.json<{ uuid: string }>();
    expect(first.uuid).toBe(second.uuid);
    expect((await req('different')).status).toBe(409);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM messages').first<{ n: number }>())?.n,
    ).toBe(1);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM deliveries').first<{ n: number }>())?.n,
    ).toBe(1);
  });
  it('maps nested JSON safely and rejects unsupported GJSON syntax and missing fields', () => {
    const rules = validateRules(
      { name: 'repository.name', commit: 'commits.0.message' },
      { title: '$name', description: '{{commit}}' },
    );
    expect(
      constructMessage(rules, {
        repository: { name: 'hello' },
        commits: [{ message: '"quoted" $name' }],
      }),
    ).toEqual({ title: 'hello', description: '"quoted" $name' });
    expect(() => constructMessage(rules, { repository: { name: 'hello' } })).toThrow(
      '缺少提取字段',
    );
    expect(() => validateRules({ bad: 'commits.#(id=1)' }, { description: '$bad' })).toThrow(
      '暂不支持',
    );
    expect(() => validateRules({ bad: '__proto__.x' }, { description: '$bad' })).toThrow();
  });
  it.each([
    ['eq', 'Alpha', 'Alpha'],
    ['ne', 'Alpha', 'Beta'],
    ['in', 'Alpha', ['Beta', 'Alpha']],
    ['not_in', 'Alpha', ['Beta', 'Gamma']],
    ['contains', 'Alpha Beta', 'ha B'],
    ['not_contains', 'Alpha', 'zzz'],
    ['starts_with', 'Alpha', 'Al'],
    ['ends_with', 'Alpha', 'ha'],
    ['is_empty', '', undefined],
    ['not_empty', 'Alpha', undefined],
    ['gt', '10', '9'],
    ['gte', '10', '10'],
    ['lt', '9', '10'],
    ['lte', '10', '10'],
  ] as const)('supports the %s condition operator', (_name, left, value) => {
    const condition: Record<string, unknown> = { field: 'source', op: _name };
    if (value !== undefined) condition.value = value;
    const rules = validateRules(
      { source: 'source', result: 'fallback' },
      { description: '{{result}}' },
      [{ when: [condition], set: { result: 'matched' } }],
    );
    expect(constructMessage(rules, { source: left, fallback: 'original' })).toEqual({
      description: 'matched',
    });
  });
  it('supports all/any, case-insensitive and variable comparisons, and set templates without recursive expansion', () => {
    const rules = validateRules(
      {
        actual: 'actual',
        expected: 'expected',
        environment: 'environment',
        service: 'service',
        result: 'fallback',
      },
      { description: '{{result}}' },
      [
        {
          match: 'any',
          when: [
            { field: 'actual', op: 'eq', value: 'missing' },
            { field: 'actual', op: 'eq', value_from: 'expected', case_sensitive: false },
          ],
          set: { result: '{{service}}@{{environment}}:$actual' },
        },
        {
          match: 'all',
          when: [
            { field: 'actual', op: 'ne', value: 'missing' },
            { field: 'environment', op: 'in', value: ['production', 'staging'] },
          ],
          set: { result: '{{service}}@{{environment}}:$actual' },
        },
      ],
    );
    expect(
      constructMessage(rules, {
        actual: 'SUCCESS',
        expected: 'success',
        environment: 'production',
        service: 'orders',
        fallback: 'old',
      }),
    ).toEqual({ description: 'orders@production:SUCCESS' });
    expect(
      constructMessage(rules, {
        actual: 'SUCCESS',
        expected: 'success',
        environment: 'development',
        service: '{{environment}}',
        fallback: 'old',
      }),
    ).toEqual({ description: '{{environment}}@development:SUCCESS' });
    const ordered = validateRules(
      { status: 'status', result: 'status' },
      { description: '$result' },
      [
        { when: [{ field: 'status', op: 'eq', value: 'raw' }], set: { result: 'first' } },
        { when: [{ field: 'status', op: 'eq', value: 'raw' }], set: { result: 'second' } },
      ],
    );
    expect(constructMessage(ordered, { status: 'raw' })).toEqual({ description: 'second' });
  });
  it('validates condition variables, values and numeric inputs', () => {
    const extract = { source: 'source', result: 'fallback' },
      construct = { description: '$result' };
    expect(() =>
      validateRules(extract, construct, [
        { when: [{ field: 'missing', op: 'eq', value: 'x' }], set: { result: 'x' } },
      ]),
    ).toThrow('未定义');
    expect(() =>
      validateRules(extract, construct, [
        { when: [{ field: 'source', op: 'eq', value: 'x' }], set: { missing: 'x' } },
      ]),
    ).toThrow('未定义');
    expect(() =>
      validateRules(extract, construct, [
        { when: [{ field: 'source', op: 'unknown', value: 'x' }], set: { result: 'x' } },
      ]),
    ).toThrow('不支持');
    expect(() =>
      validateRules(extract, construct, [
        { when: [{ field: 'source', op: 'in', value: [] }], set: { result: 'x' } },
      ]),
    ).toThrow('1–50');
    const rules = validateRules(extract, construct, [
      { when: [{ field: 'source', op: 'gt', value: 1 }], set: { result: 'x' } },
    ]);
    expect(() => constructMessage(rules, { source: 'not-a-number', fallback: 'old' })).toThrow(
      '不是有效数值',
    );
  });
  it('applies condition rules to inbound Webhooks and preserves them when an older PUT omits the field', async () => {
    const config = {
      name: 'condition',
      channel: 'none',
      extract_rule: { status_raw: 'status', status_text: 'status', service: 'service' },
      condition_rule: [
        {
          when: [{ field: 'status_raw', op: 'eq', value: 'success' }],
          set: { status_text: '{{service}} succeeded' },
        },
      ],
      construct_rule: { content: '{{status_text}}' },
    };
    const created = await (
      await request('/api/webhook', config)
    ).json<{ data: { id: string; path: string } }>();
    const response = await SELF.fetch(origin + created.data.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'success', service: 'orders' }),
    });
    expect(response.status).toBe(200);
    const submitted = await response.json<{ uuid: string }>();
    const message = await env.DB.prepare('SELECT payload FROM messages WHERE id=?')
      .bind(submitted.uuid)
      .first<{ payload: string }>();
    expect(JSON.parse(message!.payload)).toMatchObject({ content: 'orders succeeded' });
    const { condition_rule: conditionRule, ...legacy } = config;
    expect(
      (await request(`/api/webhook/${created.data.id}`, legacy, env.ADMIN_PASSWORD, 'PUT')).status,
    ).toBe(200);
    const list = await (
      await request('/api/webhook')
    ).json<{ data: { condition_rule: string }[] }>();
    expect(JSON.parse(list.data[0]!.condition_rule)).toEqual(
      conditionRule.map((rule) => ({ match: 'all', ...rule })),
    );
  });
  it('authenticates an inbound webhook, deduplicates events, rotates credentials and disables it', async () => {
    const created = await (
      await request('/api/webhook', {
        name: 'build',
        channel: 'none',
        auth_required: true,
        extract_rule: { text: 'event.message' },
        construct_rule: { description: '$text' },
      })
    ).json<{ data: { id: string; token: string; path: string } }>();
    const trigger = (token: string) =>
      SELF.fetch(origin + created.data.path, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': 'event-1',
        },
        body: JSON.stringify({ event: { message: 'build done' } }),
      });
    expect((await trigger('wrong')).status).toBe(401);
    const a = await trigger(created.data.token);
    expect(a.status).toBe(200);
    const result = await a.json<{ uuid: string }>();
    expect((await (await trigger(created.data.token)).json<{ uuid: string }>()).uuid).toBe(
      result.uuid,
    );
    const list = await (await request('/api/webhook')).text();
    expect(list).not.toContain(created.data.token);
    const rotated = await (
      await request(`/api/webhook/${created.data.id}/rotate`, {})
    ).json<{ data: { token: string } }>();
    expect((await trigger(created.data.token)).status).toBe(401);
    await request(
      `/api/webhook/${created.data.id}`,
      { enabled: false },
      env.ADMIN_PASSWORD,
      'PATCH',
    );
    expect((await trigger(rotated.data.token)).status).toBe(403);
  });
  it('preserves records by default and prunes only old, completed messages when explicitly configured', async () => {
    const completed = await push({ description: 'old complete' }),
      pending = await createMessage(env, payload, 'none', true, [{ channel: 'none', to: '' }]);
    await env.DB.prepare('UPDATE messages SET created_at=1').run();
    await maintenance(env);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM messages').first<{ n: number }>())?.n,
    ).toBe(2);
    await request('/api/settings', { retention_days: 7 }, env.ADMIN_PASSWORD, 'PUT');
    await maintenance(env);
    expect(
      await env.DB.prepare('SELECT id FROM messages WHERE id=?').bind(completed.uuid).first(),
    ).toBeNull();
    expect(
      await env.DB.prepare('SELECT id FROM messages WHERE id=?').bind(pending.id).first(),
    ).not.toBeNull();
  });
});

describe('unrestricted channel characters and administrator token length', () => {
  it.each(['x', 'a'.repeat(1024)])(
    'accepts nonempty admin tokens without a dedicated length limit (%#. token)',
    async (token) => {
      const bindings = { ...env, ADMIN_PASSWORD: token };
      const call = (path: string, options: RequestInit = {}) =>
        worker.fetch(new Request(origin + path, options), bindings, createExecutionContext());
      const first = await call('/api/session', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: env.ADMIN_USERNAME, password: token }),
      });
      expect(first.status).toBe(200);
      const challenge = (await first.json<{ data: { challenge: string } }>()).data.challenge;
      const response = await call('/api/session', {
        method: 'POST',
        headers: { Origin: origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ challenge, totp: await totpCode(bindings.ADMIN_TOTP_SECRET) }),
      });
      expect(response.status).toBe(200);
      const cookie = response.headers.get('Set-Cookie')!.split(';')[0]!;
      expect((await call('/api/channel', { headers: { Cookie: cookie } })).status).toBe(200);
      expect(
        (await call('/api/channel', { headers: { Authorization: `Bearer ${token}` } })).status,
      ).toBe(200);
      expect(
        (await call('/api/channel', { headers: { Authorization: 'Bearer incorrect' } })).status,
      ).toBe(401);
      const empty = await worker.fetch(
        new Request(origin + '/api/channel'),
        { ...env, ADMIN_PASSWORD: '' },
        createExecutionContext(),
      );
      expect(empty.status).toBe(503);
    },
  );
  it('round-trips Unicode and URL-reserved names through CRUD, push, groups and Webhooks', async () => {
    const names = ['我的手机 📱 / ?#%&+', '..', "' OR 1=1 --", '📱'.repeat(64)];
    for (const name of names) {
      const path = `/api/channel?name=${encodeURIComponent(name)}`;
      await saveChannel(name, 'none');
      expect(await (await request(path)).json()).toMatchObject({
        success: true,
        data: { name, type: 'none' },
      });
      expect((await push({ channel: name, description: '特殊名称测试' })).status).toBe(2);
      await saveChannel('test-group', 'group', { members: [{ channel: name }] });
      expect((await push({ channel: 'test-group', description: '群组测试' })).status).toBe(2);
      await request('/api/channel?name=test-group', undefined, env.ADMIN_PASSWORD, 'DELETE');
      const hook = await request('/api/webhook', {
        name: '映射测试',
        channel: name,
        extract_rule: {},
        construct_rule: { content: '测试' },
      });
      expect(hook.status).toBe(200);
      const result = await hook.json<{ data: { id: string } }>();
      await request(`/api/webhook/${result.data.id}`, undefined, env.ADMIN_PASSWORD, 'DELETE');
      expect((await request(path, { enabled: false }, env.ADMIN_PASSWORD, 'PATCH')).status).toBe(
        200,
      );
      expect(await (await request(path)).json()).toMatchObject({ data: { name, enabled: false } });
      expect((await request(path, undefined, env.ADMIN_PASSWORD, 'DELETE')).status).toBe(200);
      expect((await request(path)).status).toBe(404);
    }
    for (const name of ['', '📱'.repeat(65)])
      expect(
        (
          await request(
            `/api/channel?name=${encodeURIComponent(name)}`,
            { type: 'none', config: {} },
            env.ADMIN_PASSWORD,
            'PUT',
          )
        ).status,
      ).toBe(400);
    expect(await (await request('/api/channel')).json()).toMatchObject({ data: [] });
  });
});

it('keeps idempotency keys isolated when channel names contain colons', async () => {
  await saveChannel('a', 'none');
  await saveChannel('a:b', 'none');
  const send = (channel: string, key: string) =>
    SELF.fetch(origin + '/push/admin', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${'test-push-token-00000000000000000000000000000'}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ channel, description: 'isolated' }),
    });
  const first = await send('a', 'b:key'),
    second = await send('a:b', 'key');
  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  const a = await first.json<{ uuid: string }>(),
    b = await second.json<{ uuid: string }>();
  expect(a.uuid).not.toBe(b.uuid);
});

describe('optional webhook Authorization', () => {
  it('defaults to URL-only, allows explicit opt-in and revokes old tokens across mode changes', async () => {
    const config = {
      name: 'optional',
      channel: 'none',
      extract_rule: { text: 'message' },
      construct_rule: { content: '$text' },
    };
    const create = await request('/api/webhook', config);
    expect(create.status).toBe(200);
    const { data: hook } = await create.json<{
      data: { id: string; path: string; auth_required: boolean; token?: string };
    }>();
    expect(hook.auth_required).toBe(false);
    expect(hook.token).toBeUndefined();
    const trigger = (token?: string) =>
      SELF.fetch(origin + hook.path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ message: 'hello' }),
      });
    expect((await trigger()).status).toBe(200);
    expect((await trigger('third-party-header')).status).toBe(200);
    expect((await request(`/api/webhook/${hook.id}/rotate`, {})).status).toBe(409);
    const update = (auth?: boolean) =>
      request(
        `/api/webhook/${hook.id}`,
        { ...config, ...(auth === undefined ? {} : { auth_required: auth }) },
        env.ADMIN_PASSWORD,
        'PUT',
      );
    const { data: secured } = await (
      await update(true)
    ).json<{ data: { token: string; auth_required: boolean } }>();
    expect(secured.auth_required).toBe(true);
    expect((await trigger()).status).toBe(401);
    expect((await trigger('wrong')).status).toBe(401);
    expect((await trigger(secured.token)).status).toBe(200);
    await update();
    expect((await trigger()).status).toBe(401);
    expect((await trigger(secured.token)).status).toBe(200);
    await update(false);
    expect((await trigger()).status).toBe(200);
    expect(
      await env.DB.prepare('SELECT token_hash FROM webhooks WHERE id=?').bind(hook.id).first(),
    ).toEqual({ token_hash: '' });
    const { data: fresh } = await (await update(true)).json<{ data: { token: string } }>();
    expect(fresh.token).not.toBe(secured.token);
    expect((await trigger(secured.token)).status).toBe(401);
    await update(false);
    await request(`/api/webhook/${hook.id}`, { enabled: false }, env.ADMIN_PASSWORD, 'PATCH');
    expect((await trigger()).status).toBe(403);
  });
  it('rejects non-boolean auth settings and hides stored credentials in list responses', async () => {
    const config = {
      name: 'validation',
      channel: 'none',
      extract_rule: {},
      construct_rule: { content: 'hello' },
    };
    expect((await request('/api/webhook', { ...config, auth_required: 'false' })).status).toBe(400);
    const { data: hook } = await (
      await request('/api/webhook', { ...config, auth_required: true })
    ).json<{ data: { id: string; token: string } }>();
    expect(
      (
        await request(
          `/api/webhook/${hook.id}`,
          { ...config, auth_required: 0 },
          env.ADMIN_PASSWORD,
          'PUT',
        )
      ).status,
    ).toBe(400);
    const list = await (await request('/api/webhook')).text();
    expect(list).toContain('"auth_required":1');
    expect(list).not.toContain(hook.token);
    expect(list).not.toContain('token_hash');
  });
});
