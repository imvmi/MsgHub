import { Hono } from 'hono';
import { channelName, getChannel } from '../channels/config';
import {
  configured,
  cookieToken,
  createSession,
  createLoginChallenge,
  completeLoginChallenge,
  rateLimit,
  authenticate,
  sameOrigin,
  sessionCookie,
} from '../auth';
import { nowSeconds } from '../delivery';
import { ApiError } from '../errors';
import { activeUser, asActor, defaultChannel, ownerId, userByName } from '../identity';
import { field, parseInput, pushInput } from '../input';
import { verifyPassword } from '../passwords';
import { bearer, equalToken, hashToken } from '../security';
import { idempotencyKey, submit } from '../submit';
import { constructMessage, validateRules, type WebhookRow } from '../webhook';
import { channelTypes, type AppEnv, type Channel, type MessageRow } from '../types';
import { version } from '../../package.json';

// Routes reachable without a management session: login, push, inbound Webhooks, shares, client sockets.
export const publicRoutes = new Hono<{ Bindings: AppEnv }>();

async function authorizePush(env: AppEnv, token: string, channel: Channel): Promise<void> {
  configured(env);
  const user = await activeUser(env, ownerId(env));
  if (!user.push_auth_required && !channel.tokenHash) return;
  if (!token) throw new ApiError('需要推送 Token', 401);
  const globalMatch =
    !!user.push_auth_required &&
    !!user.push_token_hash &&
    (await equalToken(await hashToken(token), user.push_token_hash));
  const scopedMatch = channel.tokenHash
    ? await equalToken(await hashToken(token), channel.tokenHash)
    : false;
  if (!globalMatch && !scopedMatch) throw new ApiError('无效的推送 Token', 401);
}

publicRoutes.get('/api/status', (c) =>
  c.json({
    success: true,
    data: { name: '星驿 MsgHub', version, mode: 'multi-user', channels: channelTypes },
  }),
);

publicRoutes.get('/api/register_client/:username', async (c) => {
  configured(c.env);
  await rateLimit(c.env, `client-connect:${c.req.header('CF-Connecting-IP') || 'local'}`, 30, 60);
  const user = await userByName(c.env, c.req.param('username'));
  if (!user || !user.enabled) throw new ApiError('用户不存在或已禁用', 404);
  c.env = { ...c.env, ACTOR: asActor(c.env, user) };
  const channel = await getChannel(c.env, c.req.query('channel') || 'client');
  if (channel.type !== 'client' || !channel.enabled) throw new ApiError('客户端渠道不可用', 403);
  const secret = bearer(c.req.raw) || c.req.query('secret') || '';
  if (!secret || !(await equalToken(secret, channel.config.secret || '')))
    throw new ApiError('客户端连接密钥不正确', 401);
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket')
    throw new ApiError('请使用 WebSocket 连接', 400);
  return c.env.CLIENTS.getByName(JSON.stringify([user.id, channel.name])).fetch(
    new Request('https://client.internal/', {
      headers: {
        Upgrade: 'websocket',
        'X-Client-Identity': JSON.stringify({
          owner: user.id,
          channel: channel.name,
          fingerprint: channel.fingerprint,
          version: user.auth_version,
          expires: Date.now() + 8 * 3600000,
        }),
      },
    }),
  );
});

publicRoutes.post('/api/session', async (c) => {
  configured(c.env);
  sameOrigin(c.req.raw);
  const input = await parseInput(c.req.raw);
  const ip = c.req.header('CF-Connecting-IP') || 'local';
  if (input.challenge !== undefined || input.totp !== undefined) {
    await rateLimit(c.env, `login-totp:${ip}`, 10, 300);
    const result = await completeLoginChallenge(
      c.env,
      field(input, 'challenge', 256),
      field(input, 'totp', 16),
    );
    c.header('Set-Cookie', sessionCookie(result.session, c.req.raw));
    return c.json({ success: true, data: result.actor });
  }
  await rateLimit(c.env, `login:${ip}`, 10, 600);
  const user = await userByName(c.env, field(input, 'username', 128));
  const password = field(input, 'password', user?.id === 'owner' ? Infinity : 1024);
  const adminValid = user?.id === 'owner' && (await equalToken(password, c.env.ADMIN_PASSWORD));
  const valid = adminValid || (await verifyPassword(password, user?.password_hash ?? null));
  if (!user || !user.enabled || !valid) throw new ApiError('用户名或密码不正确，或账号已禁用', 401);
  const actor = asActor(c.env, user);
  if (actor.role === 'owner') {
    const challenge = await createLoginChallenge(c.env, actor);
    return c.json({ success: true, data: { totp_required: true, challenge, expires_in: 300 } });
  }
  const session = await createSession(c.env, actor);
  c.header('Set-Cookie', sessionCookie(session, c.req.raw));
  return c.json({ success: true, data: actor });
});
publicRoutes.get('/api/session', async (c) => {
  return c.json({ success: true, data: await authenticate(c.env, c.req.raw) });
});
publicRoutes.delete('/api/session', async (c) => {
  sameOrigin(c.req.raw);
  const token = cookieToken(c.req.raw);
  if (token)
    await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash=?')
      .bind(await hashToken(token))
      .run();
  c.header('Set-Cookie', sessionCookie('', c.req.raw, 0));
  return c.json({ success: true });
});
publicRoutes.all('/webhook/:id', async (c) => {
  if (!['GET', 'POST'].includes(c.req.method)) {
    c.header('Allow', 'GET, POST');
    return c.json({ success: false, message: '仅支持 GET / POST' }, 405);
  }
  configured(c.env);
  const row = await c.env.DB.prepare('SELECT * FROM webhooks WHERE id=?')
    .bind(c.req.param('id'))
    .first<WebhookRow>();
  if (
    !row ||
    (row.auth_required === 1 &&
      (!bearer(c.req.raw) ||
        !(await equalToken(await hashToken(bearer(c.req.raw)), row.token_hash))))
  )
    throw new ApiError('Webhook 或令牌无效', 401);
  if (!row.enabled) throw new ApiError('Webhook 已禁用', 403);
  c.env = { ...c.env, ACTOR: asActor(c.env, await activeUser(c.env, row.owner_id)) };
  await rateLimit(c.env, `webhook:${row.id}`, 60, 60);
  const raw = await parseInput(c.req.raw);
  const rules = validateRules(
    JSON.parse(row.extract_rule),
    JSON.parse(row.construct_rule),
    JSON.parse(row.condition_rule),
  );
  const input = pushInput(constructMessage(rules, raw));
  return c.json(
    await submit(
      c.env,
      await getChannel(c.env, row.channel),
      input.payload,
      true,
      idempotencyKey(c.req.raw, `webhook:${row.id}`),
    ),
  );
});
publicRoutes.get('/api/shared/:token', async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT m.payload,m.created_at FROM shares s JOIN messages m ON m.id=s.message_id
    JOIN users u ON u.id=m.owner_id AND u.enabled=1 WHERE s.token_hash=? AND s.expires_at>?`,
  )
    .bind(await hashToken(c.req.param('token')), nowSeconds())
    .first<{ payload: string; created_at: number }>();
  if (!row) throw new ApiError('分享不存在或已过期', 404);
  const payload = JSON.parse(row.payload);
  return c.json({
    success: true,
    data: {
      title: payload.title,
      description: payload.description,
      content: payload.content,
      render_mode: payload.render_mode,
      created_at: row.created_at,
    },
  });
});

publicRoutes.all('/push/:username', async (c) => {
  if (!['GET', 'POST'].includes(c.req.method))
    return c.json({ success: false, message: '仅支持 GET / POST' }, 405);
  configured(c.env);
  const user = await userByName(c.env, c.req.param('username'));
  if (!user || !user.enabled) throw new ApiError('用户不存在或已禁用', 404);
  c.env = { ...c.env, ACTOR: asActor(c.env, user) };
  const input = pushInput(await parseInput(c.req.raw));
  const name = channelName(input.channel || (await defaultChannel(c.env)));
  const channel = await getChannel(c.env, name);
  const token = bearer(c.req.raw) || input.token || c.req.query('token') || '';
  await authorizePush(c.env, token, channel);
  await rateLimit(c.env, `push:${ownerId(c.env)}:${name}`, 120, 60);
  return c.json(
    await submit(
      c.env,
      channel,
      input.payload,
      input.async,
      idempotencyKey(c.req.raw, `push:${name}`),
    ),
  );
});

publicRoutes.get('/api/message/status/:id', async (c) => {
  configured(c.env);
  const row = await c.env.DB.prepare('SELECT * FROM messages WHERE id = ?')
    .bind(c.req.param('id'))
    .first<MessageRow>();
  if (!row) throw new ApiError('消息不存在', 404);
  const token = bearer(c.req.raw);
  if (cookieToken(c.req.raw) || (token && (await equalToken(token, c.env.ADMIN_PASSWORD)))) {
    const actor = await authenticate(c.env, c.req.raw);
    if (actor.id !== row.owner_id) throw new ApiError('消息不存在', 404);
  } else {
    const user = await activeUser(c.env, row.owner_id),
      scoped = { ...c.env, ACTOR: asActor(c.env, user) };
    const channel = await getChannel(scoped, row.channel);
    const valid =
      !!token &&
      ((!!user.push_auth_required &&
        !!user.push_token_hash &&
        (await equalToken(await hashToken(token), user.push_token_hash))) ||
        (!!channel.tokenHash && (await equalToken(await hashToken(token), channel.tokenHash))));
    if (!valid) throw new ApiError('需要有效的登录会话或推送 Token', 401);
  }
  return c.json({ success: true, data: row.status, uuid: row.id });
});
