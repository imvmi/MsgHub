import { hmacBase64, safeEndpoint } from '../../security';
import type { Json } from '../http';
import {
  isMarkdown,
  mentionTargets,
  rejected,
  textFor,
  webhookPlugin,
  webhookUrl,
} from '../plugin';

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
    const prefix =
      message.to === '@all'
        ? '<at user_id="all">所有人</at>'
        : mentionTargets(message.to)
            .map((id) => `<at user_id="${id}"> </at>`)
            .join('');
    const text = prefix + textFor(message);
    const body: Json = isMarkdown(message)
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
    if (data?.code !== 0) throw rejected('lark');
  },
});
