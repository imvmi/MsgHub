import { DeliveryError } from '../../errors';
import { field } from '../../input';
import { safeEndpoint } from '../../security';
import { byteLimit, escapeHtml, providerRequest } from '../http';
import { requireEnv, type ChannelPlugin } from '../plugin';
import { withProviderToken } from '../provider-token';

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

const expiredTokenCodes = [40001, 40014, 42001];

/** 企业微信自建应用。app_id 为 CorpID|AgentID；other 为 app（应用消息）或 plugin（插件卡片）。 */
export const corpApp: ChannelPlugin = {
  validate(input, base) {
    const app_id = field(input, 'app_id', 256),
      other = field(input, 'other', 128);
    if (!app_id || !base.secret) throw new Error('应用 ID 和密钥不能为空');
    if (!/^[a-zA-Z0-9_-]+\|[1-9]\d{0,9}$/.test(app_id))
      throw new Error('企业微信 app_id 需为 CorpID|AgentID');
    corpTarget(base.account_id || '');
    if (other && !['app', 'plugin'].includes(other))
      throw new Error('企业微信客户端类型需为 app 或 plugin');
    const url = safeEndpoint(base.url || 'https://qyapi.weixin.qq.com');
    if (url.search) throw new Error('企业微信代理地址不能含查询参数');
    return { ...base, app_id, url: url.toString(), other: other || 'app' };
  },
  async send({ config }, message, context) {
    const env = requireEnv(context, '应用渠道');
    const base = safeEndpoint(config.url || 'https://qyapi.weixin.qq.com')
      .toString()
      .replace(/\/$/, '');
    const [corpId, agentId] = config.app_id?.split('|') ?? [];
    const text = message.content || message.description;
    const body: Record<string, unknown> = {
      touser: corpTarget(message.to || config.account_id || ''),
      agentid: Number(agentId),
      enable_duplicate_check: 1,
      duplicate_check_interval: 600,
    };
    if (config.other === 'plugin') {
      if (!message.url) throw new DeliveryError('企业微信插件卡片需要消息 URL');
      byteLimit(message.title, 128);
      byteLimit(message.description || text, 512);
      body.msgtype = 'textcard';
      body.textcard = {
        title: message.title || '通知',
        description: escapeHtml(message.description || text),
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
    await withProviderToken(
      env,
      ['corp_app', base, config.app_id!, config.secret!],
      async () => {
        const url = new URL(base + '/cgi-bin/gettoken');
        url.searchParams.set('corpid', corpId!);
        url.searchParams.set('corpsecret', config.secret!);
        const data = await providerRequest(url);
        if (data.errcode !== 0)
          throw corpError(typeof data.errcode === 'number' ? data.errcode : -2);
        return { token: data.access_token, expires: data.expires_in };
      },
      async (token) => {
        const url = new URL(base + '/cgi-bin/message/send');
        url.searchParams.set('access_token', token);
        const data = await providerRequest(url, body);
        if (data.errcode === 0) {
          if (data.invaliduser || data.invalidparty || data.invalidtag || data.unlicenseduser)
            throw new DeliveryError('企业微信部分接收人无效或未获许可；为避免重复发送，不自动重试');
          return;
        }
        if (typeof data.errcode !== 'number') throw new DeliveryError('应用接口未返回有效的结果码');
        if (expiredTokenCodes.includes(data.errcode)) return corpError(data.errcode);
        throw corpError(data.errcode);
      },
    );
  },
};
