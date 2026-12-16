import {defaultChannel,ownerId,ownMessage,ownWebhook} from './identity';
import {Hono} from 'hono';
import {channelName,getChannel} from './channels/config';
import {enqueueDeliveries,nowSeconds} from './delivery';
import {ApiError} from './errors';
import {field,parseInput,pushInput,record} from './input';
import {hashToken} from './security';
import {idempotencyKey,submit} from './submit';
import {constructMessage,validateRules} from './webhook';
import {rateLimit} from './auth';
import type {AppEnv,MessageRow} from './types';

// Mounted after the shared admin/session middleware.
export const consoleRoutes = new Hono<{Bindings:AppEnv}>();
for(const path of ['/message/:id','/message/:id/*']) consoleRoutes.use(path,async(c,next)=>{await ownMessage(c.env,c.req.param('id')!);await next();});
for(const path of ['/webhook/:id','/webhook/:id/*']) consoleRoutes.use(path,async(c,next)=>{await ownWebhook(c.env,c.req.param('id')!);await next();});


consoleRoutes.get('/overview',async c=>{
  const [counts,channels,hooks]=await c.env.DB.batch<Record<string,unknown>>([
    c.env.DB.prepare('SELECT status,COUNT(*) AS n FROM messages WHERE owner_id=? GROUP BY status').bind(ownerId(c.env)),
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM channels WHERE enabled=1 AND owner_id=?').bind(ownerId(c.env)),
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM webhooks WHERE enabled=1 AND owner_id=?').bind(ownerId(c.env)),
  ]);
  return c.json({success:true,data:{statuses:counts?.results,channels:channels?.results[0]?.n ?? 0,webhooks:hooks?.results[0]?.n ?? 0}});
});
consoleRoutes.post('/send',async c=>{
  const input=pushInput(await parseInput(c.req.raw));
  const channel=await getChannel(c.env,input.channel || await defaultChannel(c.env));
  return c.json(await submit(c.env,channel,input.payload,input.async,idempotencyKey(c.req.raw,`console:${channel.name}`)));
});
consoleRoutes.post('/webhook-preview',async c=>{
  await rateLimit(c.env,`webhook-preview:${ownerId(c.env)}`,60,60);
  const body=await parseInput(c.req.raw,98304),input=record(body.input);
  if(new TextEncoder().encode(JSON.stringify(input)).byteLength>32768)throw new ApiError('示例请求超过 32768 字节限制',413);
  // The same validation and rendering path as inbound requests, without submit().
  const rules=validateRules(body.extract_rule,body.construct_rule,body.condition_rule);
  return c.json({success:true,data:pushInput(constructMessage(rules,input)).payload});
});
consoleRoutes.delete('/channel',async c=>{
  const name=channelName(c.req.query('name') ?? '');
  if(name==='none') throw new ApiError('内置 none 渠道不可删除');
  const groups=await c.env.DB.prepare("SELECT name FROM channels WHERE type='group' AND name<>? AND owner_id=?").bind(name,ownerId(c.env)).all<{name:string}>();
  for(const row of groups.results) if((await getChannel(c.env,row.name)).config.members?.some(m=>m.channel===name)) throw new ApiError('渠道仍被群组引用，请先修改群组',409);
  if(await c.env.DB.prepare('SELECT id FROM webhooks WHERE channel=? AND owner_id=? LIMIT 1').bind(name,ownerId(c.env)).first()) throw new ApiError('渠道仍被 Webhook 引用，请先删除或修改 Webhook',409);
  if(await defaultChannel(c.env)===name) throw new ApiError('渠道是默认推送渠道，请先在设置中更换',409);
  const result=await c.env.DB.prepare(`DELETE FROM channels WHERE name=? AND owner_id=? AND NOT EXISTS
    (SELECT 1 FROM deliveries d JOIN messages m ON m.id=d.message_id WHERE d.channel_name=? AND m.owner_id=? AND d.status IN('pending','processing'))`).bind(name,ownerId(c.env),name,ownerId(c.env)).run();
  if(!result.meta.changes) {
    if(await c.env.DB.prepare('SELECT name FROM channels WHERE name=? AND owner_id=?').bind(name,ownerId(c.env)).first()) throw new ApiError('渠道有未完成投递，暂不能删除',409);
    throw new ApiError('渠道不存在',404);
  }
  return c.json({success:true});
});
consoleRoutes.get('/message',async c=>{
  const page=Number(c.req.query('p') || '0');
  if(!Number.isSafeInteger(page)||page<0||page>10000) throw new ApiError('p 必须为 0–10000 的整数');
  const q=c.req.query('q') ?? ''; if(q.length>200) throw new ApiError('搜索词过长');
  const status=c.req.query('status') || '';
  if(status&&!['1','2','3','4'].includes(status)) throw new ApiError('状态过滤无效');
  const clauses:string[]=['owner_id=?'],params:(string|number)[]=[ownerId(c.env)];
  if(q) {clauses.push("(json_extract(payload,'$.title') LIKE ? ESCAPE '\\' OR json_extract(payload,'$.description') LIKE ? ESCAPE '\\' OR json_extract(payload,'$.content') LIKE ? ESCAPE '\\')");
    const pattern=`%${q.replace(/[\\%_]/g,'\\$&')}%`;params.push(pattern,pattern,pattern);}
  if(status){clauses.push('status=?');params.push(Number(status));}
  if(c.req.query('channel')){clauses.push('channel=?');params.push(c.req.query('channel')!);}
  const where=clauses.length?` WHERE ${clauses.join(' AND ')}`:'';
  const [rows,total]=await c.env.DB.batch<Record<string,unknown>>([
    c.env.DB.prepare(`SELECT id,channel,status,async,created_at,json_extract(payload,'$.title') AS title FROM messages${where} ORDER BY created_at DESC,id DESC LIMIT 20 OFFSET ?`).bind(...params,page*20),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM messages${where}`).bind(...params),
  ]);
  return c.json({success:true,data:rows?.results,total:total?.results[0]?.n ?? 0,page});
});
consoleRoutes.delete('/message',async c=>{
  const body=await parseInput(c.req.raw);
  if(!Array.isArray(body.ids)||body.ids.length<1||body.ids.length>100) throw new ApiError('请选择 1–100 条消息');
  const ids=[...new Set(body.ids)];
  if(ids.length!==body.ids.length||ids.some(id=>typeof id!=='string'||!id||id.length>128)) throw new ApiError('消息 ID 列表无效');
  const placeholders=ids.map(()=>'?').join(',');
  const owner=ownerId(c.env);
  const selected=await c.env.DB.prepare(`SELECT id FROM messages WHERE owner_id=? AND id IN (${placeholders})`).bind(owner,...ids).all();
  if(selected.results.length!==ids.length) throw new ApiError('部分消息不存在',404);
  const pending=await c.env.DB.prepare(`SELECT d.id FROM deliveries d JOIN messages m ON m.id=d.message_id
    WHERE m.owner_id=? AND m.id IN (${placeholders}) AND d.status IN('pending','processing') LIMIT 1`).bind(owner,...ids).first();
  if(pending) throw new ApiError('所选消息中仍有正在处理的投递',409);
  const result=await c.env.DB.prepare(`DELETE FROM messages WHERE owner_id=? AND id IN (${placeholders})
    AND (SELECT COUNT(*) FROM messages WHERE owner_id=? AND id IN (${placeholders}))=?
    AND NOT EXISTS(SELECT 1 FROM deliveries d JOIN messages m ON m.id=d.message_id
      WHERE m.owner_id=? AND m.id IN (${placeholders}) AND d.status IN('pending','processing')) RETURNING id`)
    .bind(owner,...ids,owner,...ids,ids.length,owner,...ids).all<{id:string}>();
  if(result.results.length!==ids.length) throw new ApiError('消息状态已变化，请刷新后重试',409);
  return c.json({success:true,data:{deleted:result.results.length}});
});
consoleRoutes.post('/message/:id/retry',async c=>{
  const id=c.req.param('id');
  const row=await c.env.DB.prepare('SELECT * FROM messages WHERE id=?').bind(id).first<MessageRow>();
  if(!row) throw new ApiError('消息不存在',404);
  const results=await c.env.DB.batch<Record<string,unknown>>([
    c.env.DB.prepare(`UPDATE deliveries SET status='pending',attempts=0,next_attempt_at=0,last_enqueued_at=0,lease_until=0,
      lease_token=NULL,error=NULL,updated_at=? WHERE message_id=? AND status='failed' AND
      (SELECT status FROM messages WHERE id=?)=3 RETURNING id`).bind(nowSeconds(),id,id),
    c.env.DB.prepare("UPDATE messages SET async=1,status=4 WHERE id=? AND EXISTS(SELECT 1 FROM deliveries WHERE message_id=? AND status='pending')").bind(id,id),
  ]);
  const ids=results[0]?.results.map(r=>String(r.id)) ?? [];
  if(!ids.length) throw new ApiError('没有可重试的失败项，或消息仍在处理中',409);
  const queued=await enqueueDeliveries(c.env,ids);
  return c.json({success:true,uuid:id,queued,retried:ids.length});
});
consoleRoutes.delete('/message/:id',async c=>{
  const result=await c.env.DB.prepare(`DELETE FROM messages WHERE id=? AND NOT EXISTS
    (SELECT 1 FROM deliveries WHERE message_id=messages.id AND status IN('pending','processing'))`).bind(c.req.param('id')).run();
  if(!result.meta.changes) throw new ApiError('消息不存在或仍在处理中',409);
  return c.json({success:true});
});
consoleRoutes.post('/message/:id/share',async c=>{
  const id=c.req.param('id');
  if(!await c.env.DB.prepare('SELECT id FROM messages WHERE id=?').bind(id).first()) throw new ApiError('消息不存在',404);
  const body=await parseInput(c.req.raw),hours=Number(body.hours??24);
  if(![1,24,168].includes(hours)) throw new ApiError('分享有效期只能为 1、24 或 168 小时');
  const token=crypto.randomUUID()+crypto.randomUUID(),expires=nowSeconds()+hours*3600;
  await c.env.DB.batch<Record<string,unknown>>([
    c.env.DB.prepare('DELETE FROM shares WHERE message_id=?').bind(id),
    c.env.DB.prepare('INSERT INTO shares(token_hash,message_id,expires_at) VALUES(?,?,?)').bind(await hashToken(token),id,expires),
  ]);
  return c.json({success:true,data:{path:`/share/${token}`,expires_at:expires}});
});
consoleRoutes.delete('/message/:id/share',async c=>{
  await c.env.DB.prepare('DELETE FROM shares WHERE message_id=?').bind(c.req.param('id')).run();
  return c.json({success:true});
});
consoleRoutes.get('/webhook',async c=>{
  const rows=await c.env.DB.prepare('SELECT id,name,channel,enabled,auth_required,extract_rule,condition_rule,construct_rule,created_at,updated_at FROM webhooks WHERE owner_id=? ORDER BY created_at DESC').bind(ownerId(c.env)).all();
  return c.json({success:true,data:rows.results});
});
consoleRoutes.post('/webhook',async c=>{
  const body=await parseInput(c.req.raw),name=field(body,'name',64),channel=field(body,'channel',256);
  if(!name.trim()) throw new ApiError('请填写 Webhook 名称');
  if(!(await getChannel(c.env,channel)).enabled) throw new ApiError('目标渠道已禁用');
  const rules=validateRules(body.extract_rule,body.construct_rule,body.condition_rule);
  if(body.auth_required!==undefined&&typeof body.auth_required!=='boolean') throw new ApiError('auth_required 必须为布尔值');
  const auth=body.auth_required===true,id=crypto.randomUUID(),token=auth?crypto.randomUUID()+crypto.randomUUID():undefined,now=nowSeconds();
  const inserted=await c.env.DB.prepare('INSERT INTO webhooks(id,name,channel,token_hash,extract_rule,condition_rule,construct_rule,created_at,updated_at,owner_id,auth_required) SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM users WHERE id=? AND enabled=1)')
    .bind(id,name,channel,token?await hashToken(token):'',JSON.stringify(rules.extract),JSON.stringify(rules.condition),JSON.stringify(rules.construct),now,now,ownerId(c.env),auth?1:0,ownerId(c.env)).run();
  if(!inserted.meta.changes) throw new ApiError('用户已禁用',403);
  return c.json({success:true,data:{id,...(token?{token}:{}),auth_required:auth,path:`/webhook/${id}`}});
});
consoleRoutes.put('/webhook/:id',async c=>{
  const body=await parseInput(c.req.raw),name=field(body,'name',64),channel=field(body,'channel',256);
  if(!name.trim()) throw new ApiError('请填写 Webhook 名称');
  await getChannel(c.env,channel);
  if(body.auth_required!==undefined&&typeof body.auth_required!=='boolean') throw new ApiError('auth_required 必须为布尔值');
  const id=c.req.param('id');
  const old=await c.env.DB.prepare('SELECT auth_required,token_hash,condition_rule FROM webhooks WHERE id=?').bind(id).first<{auth_required:number;token_hash:string;condition_rule:string}>();
  if(!old) throw new ApiError('Webhook 不存在',404);
  const rules=validateRules(body.extract_rule,body.construct_rule,body.condition_rule===undefined?JSON.parse(old.condition_rule):body.condition_rule);
  const auth=body.auth_required===undefined?!!old.auth_required:body.auth_required;
  const token=auth&&!old.auth_required?crypto.randomUUID()+crypto.randomUUID():undefined;
  const hash=auth?(token?await hashToken(token):old.token_hash):'';
  const result=await c.env.DB.prepare('UPDATE webhooks SET name=?,channel=?,extract_rule=?,condition_rule=?,construct_rule=?,auth_required=?,token_hash=?,updated_at=? WHERE id=? AND auth_required=? AND token_hash=?')
    .bind(name,channel,JSON.stringify(rules.extract),JSON.stringify(rules.condition),JSON.stringify(rules.construct),auth?1:0,hash,nowSeconds(),id,old.auth_required,old.token_hash).run();
  if(!result.meta.changes) throw new ApiError('Webhook 状态已变化，请刷新后重试',409);
  return c.json({success:true,data:{id,path:`/webhook/${id}`,auth_required:auth,...(token?{token}:{})}});
});
consoleRoutes.patch('/webhook/:id',async c=>{
  const body=await parseInput(c.req.raw);
  if(typeof body.enabled!=='boolean') throw new ApiError('enabled 必须为布尔值');
  const result=await c.env.DB.prepare('UPDATE webhooks SET enabled=?,updated_at=? WHERE id=?').bind(body.enabled?1:0,nowSeconds(),c.req.param('id')).run();
  if(!result.meta.changes) throw new ApiError('Webhook 不存在',404);
  return c.json({success:true});
});
consoleRoutes.post('/webhook/:id/rotate',async c=>{
  const token=crypto.randomUUID()+crypto.randomUUID();
  const result=await c.env.DB.prepare('UPDATE webhooks SET token_hash=?,updated_at=? WHERE id=? AND auth_required=1').bind(await hashToken(token),nowSeconds(),c.req.param('id')).run();
  if(!result.meta.changes) throw new ApiError('请先启用 Authorization 鉴权',409);
  return c.json({success:true,data:{token}});
});
consoleRoutes.delete('/webhook/:id',async c=>{
  await c.env.DB.prepare('DELETE FROM webhooks WHERE id=?').bind(c.req.param('id')).run();
  return c.json({success:true});
});
consoleRoutes.get('/settings',async c=>{
  const row=await c.env.DB.prepare('SELECT retention_days,default_channel FROM user_settings WHERE user_id=?').bind(ownerId(c.env)).first<{retention_days:number;default_channel:string}>();
  return c.json({success:true,data:{retention_days:row?.retention_days ?? 0,default_channel:row?.default_channel || 'none'}});
});
// Accepts retention_days and/or default_channel; omitted fields keep their current value.
consoleRoutes.put('/settings',async c=>{
  const body=await parseInput(c.req.raw),days=body.retention_days;
  if(days===undefined&&body.default_channel===undefined) throw new ApiError('没有需要保存的设置');
  if(days!==undefined&&(typeof days!=='number'||!Number.isInteger(days)||days<0||days>3650)) throw new ApiError('保留天数需为 0–3650 的整数，0 表示永久保留');
  let channel:string|null=null;
  if(body.default_channel!==undefined) {
    channel=channelName(field(body,'default_channel',256));
    if(channel!=='none'&&!await c.env.DB.prepare('SELECT 1 FROM channels WHERE name=? AND owner_id=?').bind(channel,ownerId(c.env)).first()) throw new ApiError('默认渠道不存在',404);
  }
  await c.env.DB.prepare(`INSERT INTO user_settings(user_id,retention_days,default_channel) VALUES(?,COALESCE(?,0),COALESCE(?,'none'))
    ON CONFLICT(user_id) DO UPDATE SET retention_days=COALESCE(?,retention_days),default_channel=COALESCE(?,default_channel)`)
    .bind(ownerId(c.env),days??null,channel,days??null,channel).run();
  return c.json({success:true});
});
