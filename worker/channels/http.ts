import { DeliveryError } from '../errors';
import { readTextLimited } from '../input';

export type Json = Record<string, unknown>;

interface RequestOptions {
  headers?: Record<string, string>;
  /** Defaults to POST with a body and GET without one. */
  method?: string;
  /** Send `body` as-is (it must be a string) instead of JSON-encoding it. */
  rawBody?: boolean;
  /** Read the body of a 401 reply instead of failing (some providers report expired tokens this way). */
  allowAuthError?: boolean;
  /** Discard the reply body and resolve with `null`. */
  ignoreBody?: boolean;
}

/**
 * Sends JSON (POST) or nothing (GET) and parses a JSON object reply; resolves with `null` for 204
 * replies or when `ignoreBody` is set. Errors never include the URL or the provider's body, since
 * both can carry credentials.
 */
export async function requestJson(
  url: string | URL,
  body?: unknown,
  {
    headers = {},
    method,
    rawBody = false,
    allowAuthError = false,
    ignoreBody = false,
  }: RequestOptions = {},
): Promise<Json | null> {
  // Headers set later replace earlier ones whatever their case, so a caller's Content-Type wins.
  const merged = new Headers(body === undefined ? {} : { 'Content-Type': 'application/json' });
  for (const [name, value] of Object.entries(headers)) merged.set(name, value);
  try {
    const response = await fetch(url, {
      method: method ?? (body === undefined ? 'GET' : 'POST'),
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: merged,
      ...(body === undefined ? {} : { body: rawBody ? String(body) : JSON.stringify(body) }),
    });
    if (!response.ok && !(allowAuthError && response.status === 401)) {
      await response.body?.cancel();
      const delay = Number(response.headers.get('Retry-After'));
      throw new DeliveryError(
        `上游 HTTP ${response.status}`,
        response.status === 429 || response.status >= 500,
        Number.isFinite(delay) && delay > 0 ? Math.min(delay, 3600) : 30,
      );
    }
    if (ignoreBody || response.status === 204) {
      await response.body?.cancel();
      return null;
    }
    const raw = await readTextLimited(response.body, 32768);
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new DeliveryError('上游返回了无效 JSON');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new DeliveryError('上游返回了无效响应');
    return data as Json;
  } catch (error) {
    if (error instanceof DeliveryError) throw error;
    if (error instanceof Error && ['TypeError', 'TimeoutError', 'AbortError'].includes(error.name))
      throw new DeliveryError('上游连接失败或超时，投递结果可能不确定', true);
    throw new DeliveryError('上游响应读取失败');
  }
}

/** Like `requestJson`, but a reply without a JSON object is an error. */
export async function providerRequest(
  url: string | URL,
  body?: unknown,
  headers: Record<string, string> = {},
  allowAuthError = false,
): Promise<Json> {
  const data = await requestJson(url, body, { headers, allowAuthError });
  if (!data) throw new DeliveryError('上游返回了无效响应');
  return data;
}

export function byteLimit(text: string, limit: number) {
  if (new TextEncoder().encode(text).byteLength > limit)
    throw new DeliveryError(`消息超过该渠道的 ${limit} 字节限制`);
}

export const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  );
