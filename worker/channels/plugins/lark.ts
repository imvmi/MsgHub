import { DeliveryError } from '../../errors';
import { hmacBase64, safeEndpoint } from '../../security';
import type { Json } from '../http';
import { isMarkdown, mentionTargets, textFor, webhookPlugin, webhookUrl } from '../plugin';

/** Hints for the error codes Feishu / Lark custom bots return most often. */
const errorHints: Record<number, string> = {
  9499: '请求格式错误或消息超过 20 KB',
  19001: 'Webhook 地址无效，请重新复制机器人的 Webhook URL',
  19002: 'Webhook 地址无效，请重新复制机器人的 Webhook URL',
  19021: '签名校验失败：机器人开启了「签名校验」时需填写相同的签名密钥，未开启时请清空签名密钥',
  19022: 'IP 不在白名单：机器人开启了「IP 白名单」，而本服务的出口 IP 不固定，请关闭该项',
  19024: '消息不含自定义关键词：请让标题或内容包含机器人设置的关键词，或关闭「自定义关键词」',
  11232: '发送过于频繁，已触发飞书限流',
};

/** Feishu's own short error text, kept only when it is plain ASCII and short. */
function providerMessage(data: Json | null) {
  const msg = data?.msg ?? data?.StatusMessage;
  return typeof msg === 'string' && /^[\x20-\x7e]{1,120}$/.test(msg) ? `（${msg}）` : '';
}

/** 飞书 / Lark 群机器人 */
export const lark = webhookPlugin({
  validate: (_input, base) =>
    webhookUrl(
      base,
      (url) =>
        ['open.feishu.cn', 'open.larksuite.com'].includes(url.hostname) &&
        url.pathname.startsWith('/open-apis/bot/v2/hook/'),
      '请填写飞书或 Lark 机器人 Webhook URL',
    ),
  async request({ config }, message) {
    const markdown = isMarkdown(message);
    // Text messages and card lark_md use different mention syntax.
    const mention = (id: string) =>
      markdown ? `<at id=${id}></at>` : `<at user_id="${id}">${id === 'all' ? '所有人' : ''}</at>`;
    const prefix = (message.to === '@all' ? ['all'] : mentionTargets(message.to))
      .map(mention)
      .join('');
    const text = (prefix ? prefix + ' ' : '') + textFor(message);
    const body: Json = markdown
      ? {
          msg_type: 'interactive',
          card: {
            config: { wide_screen_mode: true },
            elements: [{ tag: 'div', text: { tag: 'lark_md', content: text } }],
          },
        }
      : { msg_type: 'text', content: { text } };
    if (config.secret) {
      const timestamp = Math.floor(Date.now() / 1000).toString();
      body.timestamp = timestamp;
      body.sign = await hmacBase64(`${timestamp}\n${config.secret}`, '');
    }
    return { url: safeEndpoint(config.url ?? ''), body };
  },
  verify(data) {
    // Older bots reply with StatusCode instead of code.
    const code = data?.code ?? data?.StatusCode;
    if (code === 0) return;
    if (typeof code !== 'number')
      throw new DeliveryError('飞书 / Lark 未返回有效的结果码，请检查 Webhook URL');
    throw new DeliveryError(
      `飞书 / Lark 拒绝消息，错误码 ${code}${providerMessage(data)}：${
        errorHints[code] ?? '请检查渠道配置和消息格式'
      }`,
      code === 11232,
      60,
    );
  },
});
