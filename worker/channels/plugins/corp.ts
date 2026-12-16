import { safeEndpoint } from '../../security';
import {
  checkLength,
  isMarkdown,
  mentionTargets,
  rejected,
  textFor,
  webhookPlugin,
  webhookUrl,
} from '../plugin';

/** 企业微信群机器人 */
export const corp = webhookPlugin({
  validate: (_input, base) =>
    webhookUrl(
      base,
      (url) =>
        url.hostname === 'qyapi.weixin.qq.com' &&
        url.pathname === '/cgi-bin/webhook/send' &&
        !!url.searchParams.get('key'),
      '请填写企业微信群机器人 Webhook URL',
    ),
  async request({ config }, message) {
    const text = textFor(message),
      markdown = isMarkdown(message);
    checkLength(text, markdown ? 4096 : 2048, true);
    return {
      url: safeEndpoint(config.url ?? ''),
      body: markdown
        ? { msgtype: 'markdown', markdown: { content: text } }
        : {
            msgtype: 'text',
            text: {
              content: text,
              mentioned_list: message.to === '@all' ? ['@all'] : mentionTargets(message.to),
            },
          },
    };
  },
  verify(data) {
    if (data?.errcode !== 0) throw rejected('corp');
  },
});
