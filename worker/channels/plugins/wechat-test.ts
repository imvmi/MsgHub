import { ApiError, DeliveryError } from '../../errors';
import { field } from '../../input';
import { providerRequest } from '../http';
import { requireEnv, type ChannelPlugin } from '../plugin';
import { withProviderToken } from '../provider-token';

const expiredTokenCodes = [40001, 40014, 42001];
const reasons: Record<number, string> = {
  [-1]: '微信服务繁忙，请稍后重试',
  40001: 'AppSecret 错误或 access token 无效',
  40003: 'OpenID 无效，请确认接收人已关注当前测试号',
  40013: 'AppID 无效',
  40014: 'access token 无效',
  40036: '模板 ID 长度无效',
  40037: '模板 ID 无效，请使用当前测试号的模板',
  40125: 'AppSecret 无效',
  40164: '调用 IP 不在微信白名单中，请检查账号设置',
  40243: 'AppSecret 已被冻结',
  42001: 'access token 已过期',
  43004: '接收人尚未关注当前测试号',
  45009: '微信接口调用额度已用完',
  45011: '调用过于频繁，请稍后重试',
  47003: '模板字段或内容不符合微信要求',
};

function wechatError(code: number): DeliveryError {
  return new DeliveryError(
    `微信测试号错误 ${code}：${reasons[code] || '请求被拒绝，请检查测试号、接收人和模板配置'}`,
    code === -1 || code === 45011,
    60,
  );
}

const id = /^[a-zA-Z0-9_-]+$/;

/** 微信公众平台测试号，发送模板消息 */
export const wechatTest: ChannelPlugin = {
  validate(input, base) {
    const app_id = field(input, 'app_id', 128),
      template_id = field(input, 'template_id', 256);
    if (
      !id.test(app_id) ||
      !base.secret ||
      !id.test(base.secret) ||
      !id.test(template_id) ||
      !base.account_id ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(base.account_id)
    )
      throw new ApiError('微信测试号需要 AppID、AppSecret、模板 ID 和默认 OpenID');
    return { app_id, secret: base.secret, template_id, account_id: base.account_id };
  },
  async send({ config }, message, context) {
    const env = requireEnv(context, '微信测试号');
    const to = message.to || config.account_id || '';
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(to))
      throw new DeliveryError('微信测试号需要有效的接收人 OpenID');
    const body = {
      touser: to,
      template_id: config.template_id,
      url: message.url,
      ...(context.deliveryId ? { client_msg_id: context.deliveryId } : {}),
      data: {
        title: { value: message.title },
        text: { value: message.description },
        description: { value: message.description },
        content: { value: message.content },
      },
    };
    await withProviderToken(
      env,
      ['wechat-test', config.app_id!, config.secret!],
      async () => {
        const url = new URL('https://api.weixin.qq.com/cgi-bin/token');
        url.searchParams.set('grant_type', 'client_credential');
        url.searchParams.set('appid', config.app_id!);
        url.searchParams.set('secret', config.secret!);
        const data = await providerRequest(url);
        if (typeof data.errcode === 'number' && data.errcode !== 0) throw wechatError(data.errcode);
        return { token: data.access_token, expires: data.expires_in };
      },
      async (token) => {
        const url = new URL('https://api.weixin.qq.com/cgi-bin/message/template/send');
        url.searchParams.set('access_token', token);
        const data = await providerRequest(url, body);
        if (
          data.errcode === 0 &&
          (typeof data.msgid === 'number' || typeof data.msgid === 'string')
        )
          return;
        if (typeof data.errcode !== 'number' || data.errcode === 0)
          throw new DeliveryError('微信未返回有效的模板消息结果');
        if (expiredTokenCodes.includes(data.errcode)) return wechatError(data.errcode);
        throw wechatError(data.errcode);
      },
    );
  },
};
