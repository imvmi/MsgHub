import { ApiError, DeliveryError } from '../../errors';
import { safeEndpoint } from '../../security';
import type { PushPayload } from '../../types';
import { webhookPlugin, webhookUrl } from '../plugin';

/** Replaces {{field}} / $field placeholders in every string of the JSON template. */
function fillTemplate(value: unknown, message: PushPayload, depth = 0): unknown {
  if (depth > 12) throw new DeliveryError('自定义模板嵌套过深');
  if (typeof value === 'string') {
    const values: Record<string, string> = {
      title: message.title,
      description: message.description,
      content: message.content,
      to: message.to,
      url: message.url,
    };
    return value.replace(
      /\{\{(title|description|content|to|url)\}\}|\$(title|description|content|to|url)\b/g,
      (_all, first: string | undefined, second: string | undefined) =>
        values[first ?? second ?? ''] ?? '',
    );
  }
  if (Array.isArray(value)) return value.map((item) => fillTemplate(item, message, depth + 1));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, fillTemplate(item, message, depth + 1)]),
    );
  return value;
}

/** Any HTTPS endpoint, with a JSON body built from a template. The reply body is ignored. */
export const custom = webhookPlugin({
  validate(input, base) {
    webhookUrl(base);
    if (!input.template || typeof input.template !== 'object')
      throw new ApiError('custom.template 必须为 JSON 对象或数组');
    if (JSON.stringify(input.template).length > 8192) throw new ApiError('自定义模板太长');
    return { ...base, template: input.template };
  },
  async request({ config }, message) {
    return { url: safeEndpoint(config.url ?? ''), body: fillTemplate(config.template, message) };
  },
});
