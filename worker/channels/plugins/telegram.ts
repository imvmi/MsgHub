import { ApiError, DeliveryError } from '../../errors';
import { checkLength, isMarkdown, textFor, webhookPlugin } from '../plugin';

export const telegram = webhookPlugin({
  validate(_input, base) {
    if (!base.secret || !/^\d+:[a-zA-Z0-9_-]+$/.test(base.secret) || !base.account_id)
      throw new ApiError('Telegram 需要有效的 secret（Bot Token）和 account_id（Chat ID）');
    delete base.url;
    return base;
  },
  async request({ config }, message) {
    const text = textFor(message);
    checkLength(text, 4096);
    const chatId = message.to || config.account_id || '';
    if (!/^(?:-?\d+|@[a-zA-Z0-9_]+)$/.test(chatId))
      throw new DeliveryError('Telegram Chat ID 无效');
    return {
      url: new URL(`https://api.telegram.org/bot${config.secret}/sendMessage`),
      body: {
        chat_id: chatId,
        text,
        ...(isMarkdown(message) || message.render_mode === 'code'
          ? { parse_mode: 'Markdown' }
          : {}),
      },
    };
  },
  verify(data) {
    if (data?.ok === true) return;
    const code = data?.error_code;
    const parameters = data?.parameters as { retry_after?: unknown } | undefined;
    throw new DeliveryError(
      'Telegram API 拒绝消息，请检查消息格式、目标和 Bot 权限',
      code === 429 || (typeof code === 'number' && code >= 500),
      typeof parameters?.retry_after === 'number'
        ? Math.min(3600, Math.max(1, parameters.retry_after))
        : 30,
    );
  },
});
