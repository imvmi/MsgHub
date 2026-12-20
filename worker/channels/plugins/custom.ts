import { ApiError, DeliveryError } from '../../errors';
import { safeEndpoint } from '../../security';
import type { ChannelConfig, PushPayload } from '../../types';
import { customBodyTypes, customMethods, type CustomBodyType } from '../../../shared/api';
import { webhookPlugin, webhookUrl } from '../plugin';

const PLACEHOLDER =
  /\{\{(title|description|content|to|url)\}\}|\$(title|description|content|to|url)\b/g;

function fillString(value: string, message: PushPayload): string {
  const values: Record<string, string> = {
    title: message.title,
    description: message.description,
    content: message.content,
    to: message.to,
    url: message.url,
  };
  return value.replace(
    PLACEHOLDER,
    (_all, first: string | undefined, second: string | undefined) =>
      values[first ?? second ?? ''] ?? '',
  );
}

/** Replaces {{field}} / $field placeholders in every string of the JSON template. */
function fillTemplate(value: unknown, message: PushPayload, depth = 0): unknown {
  if (depth > 12) throw new DeliveryError('自定义模板嵌套过深');
  if (typeof value === 'string') return fillString(value, message);
  if (Array.isArray(value)) return value.map((item) => fillTemplate(item, message, depth + 1));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, fillTemplate(item, message, depth + 1)]),
    );
  return value;
}

/**
 * Header values must be single-line Latin-1, so line breaks from the message become spaces and
 * other non-ASCII text is percent-encoded (UTF-8).
 */
const headerValue = (value: string) =>
  value
    .replace(/[\r\n\t]+/g, ' ')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[^\x20-\x7e]+/g, (text) => encodeURIComponent(text))
    .trim();

/** Headers the runtime sets itself, or that would change how the request is routed or framed. */
const RESERVED =
  /^(host|content-length|transfer-encoding|connection|keep-alive|te|trailer|upgrade|expect|proxy-.*|sec-.*|cf-.*)$/i;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/;

function validateHeaders(value: unknown): { name: string; value: string }[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ApiError('custom.headers 必须为数组');
  if (value.length > 20) throw new ApiError('请求头最多 20 个');
  const seen = new Set<string>();
  return value
    .map((item: unknown) => {
      const entry = (item ?? {}) as Record<string, unknown>;
      const name = typeof entry.name === 'string' ? entry.name.trim() : '';
      const text = typeof entry.value === 'string' ? entry.value.trim() : '';
      return { name, value: text };
    })
    .filter((header) => header.name || header.value)
    .map((header) => {
      if (!HEADER_NAME.test(header.name))
        throw new ApiError(`请求头名称无效：${header.name || '（空）'}`);
      if (RESERVED.test(header.name))
        throw new ApiError(`请求头 ${header.name} 由系统设置，不能自定义`);
      const key = header.name.toLowerCase();
      if (seen.has(key)) throw new ApiError(`请求头 ${header.name} 重复`);
      seen.add(key);
      if (header.value.length > 2048) throw new ApiError(`请求头 ${header.name} 的值太长`);
      if (/[\r\n]/.test(header.value) || header.value.includes('\0'))
        throw new ApiError(`请求头 ${header.name} 不能包含换行`);
      return header;
    });
}

function validateBody(bodyType: CustomBodyType, template: unknown): unknown {
  if (bodyType === 'text') {
    if (typeof template !== 'string') throw new ApiError('纯文本请求体必须为字符串');
    if (template.length > 8192) throw new ApiError('自定义模板太长');
    return template;
  }
  if (!template || typeof template !== 'object')
    throw new ApiError('custom.template 必须为 JSON 对象或数组');
  if (bodyType === 'form') {
    if (Array.isArray(template)) throw new ApiError('表单请求体必须为 JSON 对象');
    for (const [key, item] of Object.entries(template))
      if (!['string', 'number', 'boolean'].includes(typeof item))
        throw new ApiError(`表单字段 ${key} 的值必须为字符串、数字或布尔值`);
  }
  if (JSON.stringify(template).length > 8192) throw new ApiError('自定义模板太长');
  return template;
}

function encodeBody(config: ChannelConfig, message: PushPayload) {
  const bodyType = (config.body_type ?? 'json') as CustomBodyType;
  if (bodyType === 'text') return fillString(String(config.template ?? ''), message);
  const filled = fillTemplate(config.template, message);
  if (bodyType === 'form')
    return new URLSearchParams(
      Object.entries(filled as Record<string, unknown>).map(([key, item]) => [key, String(item)]),
    ).toString();
  return JSON.stringify(filled);
}

/** Any HTTPS endpoint, with a body built from a template. The reply body is ignored. */
export const custom = webhookPlugin({
  validate(input, base) {
    webhookUrl(base);
    const method = typeof input.method === 'string' ? input.method.toUpperCase() : 'POST';
    if (!(customMethods as readonly string[]).includes(method))
      throw new ApiError(`请求方法只支持 ${customMethods.join('、')}`);
    const bodyType = typeof input.body_type === 'string' ? input.body_type : 'json';
    if (!Object.hasOwn(customBodyTypes, bodyType)) throw new ApiError('请求体格式无效');
    const headers = validateHeaders(input.headers);
    const config: ChannelConfig = { ...base, method, body_type: bodyType, headers };
    if (method !== 'GET')
      config.template = validateBody(bodyType as CustomBodyType, input.template);
    return config;
  },
  async request({ config }, message) {
    const method = config.method ?? 'POST';
    const bodyType = (config.body_type ?? 'json') as CustomBodyType;
    const headers: Record<string, string> =
      method === 'GET' ? {} : { 'Content-Type': customBodyTypes[bodyType] };
    for (const header of config.headers ?? [])
      headers[header.name] = headerValue(fillString(header.value, message));
    return {
      url: safeEndpoint(config.url ?? ''),
      method,
      headers,
      raw: true,
      body: method === 'GET' ? undefined : encodeBody(config, message),
    };
  },
});
