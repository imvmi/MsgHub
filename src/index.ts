import { Hono } from 'hono';
import { channelName, getChannel, publicChannel, resolveTargets, validateConfig } from './channels/config';
import { consumeQueue, nowSeconds, recoverOutbox } from './delivery';
import {configured,cookieToken,createSession,createLoginChallenge,completeLoginChallenge,rateLimit,authenticate,sameOrigin,sessionCookie} from './auth';
import {activeUser,asActor,defaultChannel,ownerId,userByName,type UserRow} from './identity';
import {hashPassword,verifyPassword} from './passwords';
import {userRoutes} from './users';
import {consoleRoutes} from './console';
import {idempotencyKey,submit} from './submit';
import {maintenance} from './maintenance';
import {ensureSchema} from './migrate';
import {constructMessage,validateRules,type WebhookRow} from './webhook';
import { ApiError } from './errors';
import { field, parseInput, pushInput, record } from './input';
import { bearer, equalToken, hashToken } from './security';
import { channelTypes, type AppEnv, type Channel, type ChannelRow, type MessageRow, type QueueJob } from './types';
export {ClientHub} from './client-hub';

const app = new Hono<{Bindings: AppEnv}>();

app.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  await ensureSchema(c.env.DB);
  await next();
});

async function authorizePush(env: AppEnv, token: string, channel: Channel): Promise<void> {
  configured(env);
  const user=await activeUser(env,ownerId(env));
  if (!user.push_auth_required && !channel.tokenHash) return;
  if (!token) throw new ApiError('需要推送 Token',401);
  const globalMatch = !!user.push_auth_required && !!user.push_token_hash && await equalToken(await hashToken(token),user.push_token_hash);
  const scopedMatch = channel.tokenHash ? await equalToken(await hashToken(token), channel.tokenHash) : false;
  if (!globalMatch && !scopedMatch) throw new ApiError('无效的推送 Token', 401);
}

app.get('/api/status', c => c.json({success: true, data: {name: '星驿 MsgHub', version: '0.5.0', mode: 'multi-user', channels: channelTypes}}));

app.get('/api/register_client/:username',async c=>{
  configured(c.env);
  await rateLimit(c.env,`client-connect:${c.req.header('CF-Connecting-IP')||'local'}`,30,60);
  const user=await userByName(c.env,c.req.param('username'));
  if(!user||!user.enabled)throw new ApiError('用户不存在或已禁用',404);
  c.env={...c.env,ACTOR:asActor(c.env,user)};
  const channel=await getChannel(c.env,c.req.query('channel')||'client');
  if(channel.type!=='client'||!channel.enabled)throw new ApiError('客户端渠道不可用',403);
  const secret=bearer(c.req.raw)||c.req.query('secret')||'';
  if(!secret||!await equalToken(secret,channel.config.secret||''))throw new ApiError('客户端连接密钥不正确',401);
  if(c.req.header('Upgrade')?.toLowerCase()!=='websocket')throw new ApiError('请使用 WebSocket 连接',400);
  return c.env.CLIENTS.getByName(JSON.stringify([user.id,channel.name])).fetch(new Request('https://client.internal/',{headers:{Upgrade:'websocket',
    'X-Client-Identity':JSON.stringify({owner:user.id,channel:channel.name,fingerprint:channel.fingerprint,version:user.auth_version,expires:Date.now()+8*3600000})}}));
});

app.post('/api/session',async c=>{
  configured(c.env); sameOrigin(c.req.raw);
  const input=await parseInput(c.req.raw);
  const ip=c.req.header('CF-Connecting-IP')||'local';
  if(input.challenge!==undefined||input.totp!==undefined) {
    await rateLimit(c.env,`login-totp:${ip}`,10,300);
    const result=await completeLoginChallenge(c.env,field(input,'challenge',256),field(input,'totp',16));
    c.header('Set-Cookie',sessionCookie(result.session,c.req.raw));
    return c.json({success:true,data:result.actor});
  }
  await rateLimit(c.env,`login:${ip}`,10,600);
  let user:UserRow|null;
  if(input.token!==undefined) {
    const token=field(input,'token',Infinity);
    if(!await equalToken(token,c.env.ADMIN_PASSWORD)) throw new ApiError('管理密码不正确',401);
    user=await activeUser(c.env,'owner');
  } else {
    user=await userByName(c.env,field(input,'username',128));
    const password=field(input,'password',user?.id==='owner'?Infinity:1024);
    const adminValid=user?.id==='owner' && await equalToken(password,c.env.ADMIN_PASSWORD);
    const valid=adminValid || await verifyPassword(password,user?.password_hash??null);
    if(!user||!user.enabled||!valid) throw new ApiError('用户名或密码不正确，或账号已禁用',401);
    if(!adminValid&&user.password_hash?.startsWith('pbkdf2-sha256-hmac-v1$')) {
      const upgraded=await hashPassword(password);
      await c.env.DB.prepare('UPDATE users SET password_hash=? WHERE id=? AND password_hash=?').bind(upgraded,user.id,user.password_hash).run();
    }
  }
  const actor=asActor(c.env,user);
  if(actor.role==='owner') {
    const challenge=await createLoginChallenge(c.env,actor);
    return c.json({success:true,data:{totp_required:true,challenge,expires_in:300}});
  }
  const session=await createSession(c.env,actor);
  c.header('Set-Cookie',sessionCookie(session,c.req.raw));
  return c.json({success:true,data:actor});
});
app.get('/api/session',async c=>{
  return c.json({success:true,data:await authenticate(c.env,c.req.raw)});
});
app.delete('/api/session',async c=>{
  sameOrigin(c.req.raw);
  const token=cookieToken(c.req.raw);
  if(token) await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await hashToken(token)).run();
  c.header('Set-Cookie',sessionCookie('',c.req.raw,0));
  return c.json({success:true});
});
app.all('/webhook/:id',async c=>{
  if (!['GET','POST'].includes(c.req.method)) {
    c.header('Allow','GET, POST');
    return c.json({success:false,message:'仅支持 GET / POST'},405);
  }
  configured(c.env);
  const row=await c.env.DB.prepare('SELECT * FROM webhooks WHERE id=?').bind(c.req.param('id')).first<WebhookRow>();
  if(!row||(row.auth_required===1&&(!bearer(c.req.raw)||!await equalToken(await hashToken(bearer(c.req.raw)),row.token_hash)))) throw new ApiError('Webhook 或令牌无效',401);
  if(!row.enabled) throw new ApiError('Webhook 已禁用',403);
  c.env={...c.env,ACTOR:asActor(c.env,await activeUser(c.env,row.owner_id))};
  await rateLimit(c.env,`webhook:${row.id}`,60,60);
  const raw=await parseInput(c.req.raw);
  const rules=validateRules(JSON.parse(row.extract_rule),JSON.parse(row.construct_rule),JSON.parse(row.condition_rule));
  const input=pushInput(constructMessage(rules,raw));
  return c.json(await submit(c.env,await getChannel(c.env,row.channel),input.payload,true,idempotencyKey(c.req.raw,`webhook:${row.id}`)));
});
app.get('/api/shared/:token',async c=>{
  const row=await c.env.DB.prepare(`SELECT m.payload,m.created_at FROM shares s JOIN messages m ON m.id=s.message_id
    JOIN users u ON u.id=m.owner_id AND u.enabled=1 WHERE s.token_hash=? AND s.expires_at>?`).bind(await hashToken(c.req.param('token')),nowSeconds()).first<{payload:string;created_at:number}>();
  if(!row) throw new ApiError('分享不存在或已过期',404);
  const payload=JSON.parse(row.payload);
  return c.json({success:true,data:{title:payload.title,description:payload.description,content:payload.content,
    render_mode:payload.render_mode,created_at:row.created_at}});
});


app.all('/push/:username', async c => {
  if (!['GET', 'POST'].includes(c.req.method)) return c.json({success: false, message: '仅支持 GET / POST'}, 405);
  configured(c.env);
  const user=await userByName(c.env,c.req.param('username'));
  if(!user||!user.enabled) throw new ApiError('用户不存在或已禁用',404);
  c.env={...c.env,ACTOR:asActor(c.env,user)};
  const input = pushInput(await parseInput(c.req.raw));
  const name = channelName(input.channel || (ownerId(c.env)==='owner'?defaultChannel(c.env):'none'));
  const channel = await getChannel(c.env, name);
  const token = bearer(c.req.raw) || input.token || c.req.query('token') || '';
  await authorizePush(c.env, token, channel);
  await rateLimit(c.env, `push:${ownerId(c.env)}:${name}`, 120, 60);
  return c.json(await submit(c.env,channel,input.payload,input.async,idempotencyKey(c.req.raw,`push:${name}`)));
});

app.get('/api/message/status/:id', async c => {
  configured(c.env);
  const row = await c.env.DB.prepare('SELECT * FROM messages WHERE id = ?').bind(c.req.param('id')).first<MessageRow>();
  if (!row) throw new ApiError('消息不存在', 404);
  const token = bearer(c.req.raw);
  if(cookieToken(c.req.raw)||token&&await equalToken(token,c.env.ADMIN_PASSWORD)) {
    const actor=await authenticate(c.env,c.req.raw);
    if(actor.id!==row.owner_id) throw new ApiError('消息不存在',404);
  } else {
    const user=await activeUser(c.env,row.owner_id),scoped={...c.env,ACTOR:asActor(c.env,user)};
    const channel=await getChannel(scoped,row.channel);
    const valid=!!token && ((!!user.push_auth_required&&!!user.push_token_hash&&await equalToken(await hashToken(token),user.push_token_hash)) || (!!channel.tokenHash&&await equalToken(await hashToken(token),channel.tokenHash)));
    if(!valid) throw new ApiError('需要有效的登录会话或推送 Token',401);
  }
  return c.json({success: true, data: row.status, uuid: row.id});
});

// Management endpoints accept the administrator bearer token or a valid session.
app.use('/api/*', async (c, next) => {
  c.env={...c.env,ACTOR:await authenticate(c.env,c.req.raw)};
  await next();
});

app.get('/api/channel', async c => {
  if (c.req.query('name') !== undefined) return c.json({success: true, data: publicChannel(await getChannel(c.env, c.req.query('name')!))});
  const rows = await c.env.DB.prepare('SELECT name,type,enabled,token_hash,created_at,updated_at FROM channels WHERE owner_id=? ORDER BY name').bind(ownerId(c.env)).all<Omit<ChannelRow, 'config_json'>>();
  return c.json({success: true, data: rows.results.map(({token_hash, ...row}) => ({...row, has_token: !!token_hash}))});
});

app.on('PUT', ['/api/channel/:name', '/api/channel'], async c => {
  const name = channelName(c.req.param('name') ?? c.req.query('name') ?? '');
  if (name === 'none') throw new ApiError('none 是保留的内置渠道');
  const body = await parseInput(c.req.raw);
  const type = field(body, 'type', 32);
  let supplied = body.config;
  if (body.preserve_secrets === true) {
    const old = await getChannel(c.env,name);
    if (old.type !== type) throw new ApiError('更换渠道类型时需重新填写完整配置');
    const incoming = record(supplied);
    supplied = {...incoming, url: incoming.url || old.config.url, secret: incoming.secret || old.config.secret};
  }
  const config = validateConfig(type, supplied);
  if (type === 'group') {
    if (config.members?.some(m => m.channel === name)) throw new ApiError('群组不能包含自身');
    await resolveTargets(c.env, {name, type: 'group', enabled: true, config, tokenHash: null}, '');
  }
  const previous = await c.env.DB.prepare('SELECT token_hash FROM channels WHERE owner_id=? AND name = ?').bind(ownerId(c.env),name).first<{token_hash: string | null}>();
  let tokenHash = previous?.token_hash ?? null;
  if (body.token !== undefined) {
    if (body.token === null || body.token === '') tokenHash = null;
    else {
      const token = field(body, 'token', 512);
      if (token.length < 32) throw new ApiError('渠道 Token 至少 32 字符');
      tokenHash = await hashToken(token);
    }
  }
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new ApiError('enabled 必须为布尔值');
  const serialized = JSON.stringify(config);
  const now = nowSeconds();
  await c.env.DB.prepare(`INSERT INTO channels(name,type,enabled,config_json,token_hash,created_at,updated_at,owner_id)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(owner_id,name) DO UPDATE SET type=excluded.type,enabled=excluded.enabled,
    config_json=excluded.config_json,token_hash=excluded.token_hash,updated_at=excluded.updated_at`)
    .bind(name, type, body.enabled === false ? 0 : 1, serialized, tokenHash, now, now,ownerId(c.env)).run();
  return c.json({success: true, data: {name, type}});
});

app.on('PATCH', ['/api/channel/:name', '/api/channel'], async c => {
  const body = await parseInput(c.req.raw);
  if (typeof body.enabled !== 'boolean') throw new ApiError('enabled 必须为布尔值');
  const result = await c.env.DB.prepare('UPDATE channels SET enabled = ?, updated_at = ? WHERE name = ? AND owner_id=?')
    .bind(body.enabled ? 1 : 0, nowSeconds(), channelName(c.req.param('name') ?? c.req.query('name') ?? ''),ownerId(c.env)).run();
  if (!result.meta.changes) throw new ApiError('渠道不存在', 404);
  return c.json({success: true});
});

app.route('/api',consoleRoutes);
app.route('/api/user',userRoutes);

app.get('/api/message/:id', async c => {
  const row = await c.env.DB.prepare('SELECT * FROM messages WHERE id = ? AND owner_id=?').bind(c.req.param('id'),ownerId(c.env)).first<MessageRow>();
  if (!row) throw new ApiError('消息不存在', 404);
  const deliveries = await c.env.DB.prepare('SELECT id,channel_name,target,status,attempts,error,updated_at FROM deliveries WHERE message_id = ?')
    .bind(row.id).all();
  return c.json({success: true, data: {...row, payload: JSON.parse(row.payload), deliveries: deliveries.results}});
});

app.get('*', c => {
  const path = new URL(c.req.url).pathname;
  if (path.startsWith('/api/') || path.startsWith('/push/') || path.startsWith('/webhook/')) return c.json({success:false,message:'接口不存在'},404);
  return c.env.ASSETS.fetch(c.req.raw);
});
app.notFound(c => c.json({success: false, message: '接口不存在'}, 404));
app.onError((error, c) => {
  if (error instanceof ApiError) return c.json({success: false, message: error.message}, error.status);
  console.error(JSON.stringify({event: 'request_error', errorType: error.name}));
  return c.json({success: false, message: '服务暂时不可用'}, 503);
});

export default {
  fetch: app.fetch,
  async queue(batch, env) { await ensureSchema(env.DB); await consumeQueue(batch, env); },
  async scheduled(_controller, env) { await ensureSchema(env.DB); await recoverOutbox(env); await maintenance(env); },
} satisfies ExportedHandler<AppEnv, QueueJob>;
