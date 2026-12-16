import { env } from 'cloudflare:workers';
import { SELF } from 'cloudflare:test';
import { it, expect } from 'vitest';
import { saveChannel, request, push } from './helpers';
const secret = 'websocket-secret-000000000000000000000';
const url = (name: string) =>
  `https://push.example.com/api/register_client/admin?channel=${encodeURIComponent(name)}`;
function next(socket: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket did not receive message')), 3000);
    socket.addEventListener(
      'message',
      (event) => {
        clearTimeout(timer);
        try {
          resolve(JSON.parse(String(event.data)));
        } catch (e) {
          reject(e);
        }
      },
      { once: true },
    );
  });
}
async function connect(name: string) {
  const response = await SELF.fetch(url(name), {
    headers: { Upgrade: 'websocket', Authorization: `Bearer ${secret}` },
  });
  expect(response.status).toBe(101);
  const socket = response.webSocket!;
  const hello = next(socket);
  socket.accept();
  expect((await hello).description).toBe('客户端连接成功！');
  return socket;
}
it('authenticates WebSockets, delivers stored messages, replaces old clients and blocks edited-channel connections', async () => {
  const name = 'client-' + crypto.randomUUID();
  await saveChannel(name, 'client', { secret });
  expect(
    (
      await SELF.fetch(url(name), {
        headers: { Upgrade: 'websocket', Authorization: 'Bearer wrong' },
      })
    ).status,
  ).toBe(401);
  expect(
    (await SELF.fetch(url(name), { headers: { Authorization: `Bearer ${secret}` } })).status,
  ).toBe(400);
  const first = await connect(name);
  let second: WebSocket | undefined;
  try {
    const received = next(first);
    const result = await push({ channel: name, title: '客户端消息', content: 'hello' });
    expect(result.status).toBe(2);
    expect(await received).toMatchObject({ title: '客户端消息', content: 'hello', channel: name });
    const bye = next(first);
    second = await connect(name);
    expect((await bye).description).toContain('其他客户端');
    const received2 = next(second);
    expect((await push({ channel: name, description: 'new client' })).status).toBe(2);
    expect((await received2).description).toBe('new client');
    await saveChannel(name, 'client', { secret: 'new-client-secret-00000000000000000000' });
    const blocked = await push({ channel: name, description: 'do not leak' });
    expect(blocked.status).toBe(3);
  } finally {
    first.close();
    second?.close();
  }
});
it('retries offline asynchronous clients and isolates same-name channels across users', async () => {
  const name = 'client-' + crypto.randomUUID();
  await saveChannel(name, 'client', { secret });
  const offline = await push({ channel: name, description: 'offline' });
  expect(offline.status).toBe(3);
  const created = await request('/api/user', { username: 'socket_user', password: 'Password-123' });
  const { data: user } = await created.json<{ data: { id: string } }>();
  expect(user.id).toBeTruthy();
  const wrongUser = await SELF.fetch(
    `https://push.example.com/api/register_client/socket_user?channel=${name}`,
    { headers: { Upgrade: 'websocket', Authorization: `Bearer ${secret}` } },
  );
  expect(wrongUser.status).toBe(404);
  const socket = await connect(name);
  try {
    await env.DB.prepare('UPDATE users SET auth_version=auth_version+1 WHERE id=?')
      .bind('owner')
      .run();
    const blocked = await push({ channel: name, description: 'old authorization' });
    expect(blocked.status).toBe(3);
  } finally {
    socket.close();
  }
});
it('deduplicates concurrent delivery retries within a client object', async () => {
  const name = 'client-' + crypto.randomUUID();
  await saveChannel(name, 'client', { secret });
  const socket = await connect(name);
  try {
    const stub = env.CLIENTS.getByName(JSON.stringify(['owner', name])),
      id = crypto.randomUUID();
    const messages: unknown[] = [];
    socket.addEventListener('message', (e) => {
      messages.push(e.data);
    });
    const message = {
      title: 'dedup',
      description: 'same delivery',
      content: '',
      url: '',
      to: '',
      render_mode: 'raw' as const,
    };
    const received = next(socket);
    expect(await Promise.all([stub.publish(message, id), stub.publish(message, id)])).toEqual([
      true,
      true,
    ]);
    await received;
    await new Promise((r) => setTimeout(r, 50));
    expect(messages).toHaveLength(1);
  } finally {
    socket.close();
  }
});
