import { DeliveryError } from '../errors';
import { safeEndpoint } from '../security';
import type { AppEnv, Channel, PushPayload } from '../types';
import { cachedToken, invalidateToken } from './provider-token';
import { providerRequest, byteLimit } from './http';
export function larkTarget(raw: string) {
  const match = /^(open_id|user_id|union_id|email|chat_id):([^\s:]{1,256})$/.exec(raw);
  if (!match)
    throw new DeliveryError('飞书接收人需为 open_id/user_id/union_id/email/chat_id:对应值');
  return { type: match[1]!, id: match[2]! };
}
export function corpTarget(raw: string) {
  if (!raw || raw.length > 1024 || !/^(@all|[a-zA-Z0-9_@.-]+(?:\|[a-zA-Z0-9_@.-]+)*)$/.test(raw))
    throw new DeliveryError('企业微信接收人需为 UserID，多个用 | 分隔，或 @all');
  return raw;
}
function corpError(code: number) {
  return new DeliveryError(
    `企业微信错误 ${code}：${code === 60020 || code === 40164 ? '调用 IP 未获许可，请配置可信 IP 或固定出口代理' : code === 81013 ? '接收人不在应用可见范围内' : '请检查应用凭据、权限、接收人和消息格式'}`,
    code === -1 || code === 45009,
    60,
  );
}
export async function sendApp(
  env: AppEnv,
  channel: Channel,
  message: PushPayload,
  deliveryId?: string,
) {
  const c = channel.config,
    isLark = channel.type === 'lark_app';
  const base = safeEndpoint(
    c.url || (isLark ? 'https://open.feishu.cn' : 'https://qyapi.weixin.qq.com'),
  )
    .toString()
    .replace(/\/$/, '');
  const corp = c.app_id?.split('|') || [],
    text = message.content || message.description;
  let body: Record<string, unknown>, path: string;
  if (isLark) {
    const to = larkTarget(message.to || c.account_id || '');
    byteLimit(text, 20000);
    const markdown = message.render_mode !== 'raw' && !!message.content;
    body = {
      receive_id: to.id,
      msg_type: markdown ? 'interactive' : 'text',
      content: JSON.stringify(
        markdown
          ? {
              config: { wide_screen_mode: true },
              elements: [
                {
                  tag: 'div',
                  text: {
                    tag: 'lark_md',
                    content: message.render_mode === 'code' ? `\`\`\`\n${text}\n\`\`\`` : text,
                  },
                },
              ],
            }
          : { text },
      ),
      ...(deliveryId ? { uuid: deliveryId } : {}),
    };
    path = `/open-apis/im/v1/messages?receive_id_type=${to.type}`;
  } else {
    const to = corpTarget(message.to || c.account_id || '');
    body = {
      touser: to,
      agentid: Number(corp[1]),
      enable_duplicate_check: 1,
      duplicate_check_interval: 600,
    };
    path = '/cgi-bin/message/send';
    if (c.other === 'plugin') {
      if (!message.url) throw new DeliveryError('企业微信插件卡片需要消息 URL');
      byteLimit(message.title, 128);
      byteLimit(message.description || text, 512);
      const escape = (v: string) =>
        v.replace(
          /[&<>"']/g,
          (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
        );
      body.msgtype = 'textcard';
      body.textcard = {
        title: message.title || '通知',
        description: escape(message.description || text),
        url: message.url,
      };
    } else if (message.content && message.render_mode === 'markdown') {
      byteLimit(text, 2048);
      body.msgtype = 'markdown';
      body.markdown = { content: text };
    } else {
      const content = [message.title, text].filter(Boolean).join('\n');
      byteLimit(content, 2048);
      body.msgtype = 'text';
      body.text = { content };
    }
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await cachedToken(env, [channel.type, base, c.app_id!, c.secret!], async () => {
      if (isLark) {
        const data = await providerRequest(
          base + '/open-apis/auth/v3/tenant_access_token/internal',
          { app_id: c.app_id, app_secret: c.secret },
        );
        if (data.code !== 0)
          throw new DeliveryError(
            `飞书令牌请求被拒绝（${typeof data.code === 'number' ? data.code : '无错误码'}）`,
            data.code === 99991400,
            60,
          );
        return { token: data.tenant_access_token, expires: data.expire };
      }
      const url = new URL(base + '/cgi-bin/gettoken');
      url.searchParams.set('corpid', corp[0]!);
      url.searchParams.set('corpsecret', c.secret!);
      const data = await providerRequest(url);
      if (data.errcode !== 0) throw corpError(typeof data.errcode === 'number' ? data.errcode : -2);
      return { token: data.access_token, expires: data.expires_in };
    });
    const url = new URL(base + path);
    if (!isLark) url.searchParams.set('access_token', token.value);
    const data = await providerRequest(
      url,
      body,
      isLark ? { Authorization: `Bearer ${token.value}` } : {},
      isLark,
    );
    const code = isLark ? data.code : data.errcode;
    if (code === 0) {
      if (
        !isLark &&
        (data.invaliduser || data.invalidparty || data.invalidtag || data.unlicenseduser)
      )
        throw new DeliveryError('企业微信部分接收人无效或未获许可；为避免重复发送，不自动重试');
      return;
    }
    if (typeof code !== 'number') throw new DeliveryError('应用接口未返回有效的结果码');
    if (
      (isLark ? [99991661, 99991663, 99991664, 99991668] : [40001, 40014, 42001]).includes(code)
    ) {
      await invalidateToken(env, token);
      if (!attempt) continue;
    }
    throw isLark
      ? new DeliveryError(
          `飞书应用错误 ${code}：请检查应用权限、接收人和消息格式`,
          [99991400, 99991403, 230020].includes(code),
          60,
        )
      : corpError(code);
  }
}
