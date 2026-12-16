import { DeliveryError } from '../../errors';
import { field } from '../../input';
import { safeEndpoint } from '../../security';
import { byteLimit, providerRequest } from '../http';
import { requireEnv, type ChannelPlugin } from '../plugin';
import { withProviderToken } from '../provider-token';

export function larkTarget(raw: string) {
  const match = /^(open_id|user_id|union_id|email|chat_id):([^\s:]{1,256})$/.exec(raw);
  if (!match)
    throw new DeliveryError('飞书接收人需为 open_id/user_id/union_id/email/chat_id:对应值');
  return { type: match[1]!, id: match[2]! };
}

const expiredTokenCodes = [99991661, 99991663, 99991664, 99991668];

/** 飞书 / Lark 自建应用，以机器人身份发送消息 */
export const larkApp: ChannelPlugin = {
  validate(input, base) {
    const app_id = field(input, 'app_id', 256);
    if (!app_id || !base.secret) throw new Error('应用 ID 和密钥不能为空');
    larkTarget(base.account_id || '');
    const url = safeEndpoint(base.url || 'https://open.feishu.cn');
    if (
      !['open.feishu.cn', 'open.larksuite.com'].includes(url.hostname) ||
      url.pathname !== '/' ||
      url.search
    )
      throw new Error('飞书应用服务器仅支持 https://open.feishu.cn 或 https://open.larksuite.com');
    return { app_id, secret: base.secret, account_id: base.account_id, url: url.origin };
  },
  async send({ config }, message, context) {
    const env = requireEnv(context, '应用渠道');
    const base = safeEndpoint(config.url || 'https://open.feishu.cn')
      .toString()
      .replace(/\/$/, '');
    const to = larkTarget(message.to || config.account_id || '');
    const text = message.content || message.description;
    byteLimit(text, 20000);
    const markdown = message.render_mode !== 'raw' && !!message.content;
    const body = {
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
      ...(context.deliveryId ? { uuid: context.deliveryId } : {}),
    };
    await withProviderToken(
      env,
      ['lark_app', base, config.app_id!, config.secret!],
      async () => {
        const data = await providerRequest(
          base + '/open-apis/auth/v3/tenant_access_token/internal',
          { app_id: config.app_id, app_secret: config.secret },
        );
        if (data.code !== 0)
          throw new DeliveryError(
            `飞书令牌请求被拒绝（${typeof data.code === 'number' ? data.code : '无错误码'}）`,
            data.code === 99991400,
            60,
          );
        return { token: data.tenant_access_token, expires: data.expire };
      },
      async (token) => {
        const data = await providerRequest(
          `${base}/open-apis/im/v1/messages?receive_id_type=${to.type}`,
          body,
          { Authorization: `Bearer ${token}` },
          true,
        );
        if (data.code === 0) return;
        if (typeof data.code !== 'number') throw new DeliveryError('应用接口未返回有效的结果码');
        const error = new DeliveryError(
          `飞书应用错误 ${data.code}：请检查应用权限、接收人和消息格式`,
          [99991400, 99991403, 230020].includes(data.code),
          60,
        );
        if (expiredTokenCodes.includes(data.code)) return error;
        throw error;
      },
    );
  },
};
