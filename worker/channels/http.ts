import { DeliveryError } from '../errors';
import { readTextLimited } from '../input';
export type Json = Record<string, unknown>;
export async function providerRequest(
  url: string | URL,
  body?: unknown,
  headers: Record<string, string> = {},
  allowAuthError = false,
): Promise<Json> {
  try {
    const response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json', ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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
export function byteLimit(text: string, limit: number) {
  if (new TextEncoder().encode(text).byteLength > limit)
    throw new DeliveryError(`消息超过该渠道的 ${limit} 字节限制`);
}
