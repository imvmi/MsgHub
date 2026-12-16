import { ApiError } from './errors';
import type { PushPayload } from './types';

export async function readTextLimited(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<string> {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new ApiError(`内容超过 ${limit} 字节限制`, 413);
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ApiError('请求必须为对象');
  return value as Record<string, unknown>;
}

export async function parseInput(
  request: Request,
  limit = 32768,
): Promise<Record<string, unknown>> {
  const url = new URL(request.url);
  if (request.method === 'GET') return Object.fromEntries(url.searchParams);
  const raw = await readTextLimited(request.body, limit);
  const type = request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
  if (type === 'application/json') {
    try {
      return record(JSON.parse(raw));
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError('JSON 格式无效');
    }
  }
  if (type === 'application/x-www-form-urlencoded')
    return Object.fromEntries(new URLSearchParams(raw));
  throw new ApiError('请使用 application/json 或 application/x-www-form-urlencoded', 415);
}

export function field(input: Record<string, unknown>, key: string, limit = 16384): string {
  const value = input[key];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new ApiError(`${key} 必须为字符串`);
  if (new TextEncoder().encode(value).byteLength > limit) throw new ApiError(`${key} 太长`);
  return value;
}

export function pushInput(input: Record<string, unknown>): {
  payload: PushPayload;
  channel: string;
  async: boolean;
  token: string;
} {
  const mode = field(input, 'render_mode') || 'markdown';
  if (!['markdown', 'raw', 'code'].includes(mode))
    throw new ApiError('render_mode 必须为 markdown、raw 或 code');
  const asyncValue = input.async ?? false;
  if (![true, false, 'true', 'false'].includes(asyncValue as boolean | string))
    throw new ApiError('async 必须为 true 或 false');
  const description = field(input, 'description', 8192) || field(input, 'short', 8192);
  const content = field(input, 'content') || field(input, 'desp');
  if (!description && !content) throw new ApiError('description 或 content 至少填写一项');
  const url = field(input, 'url', 2048);
  if (url) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new ApiError('消息 url 无效');
    }
    if (!['https:', 'http:'].includes(parsed.protocol))
      throw new ApiError('消息 url 必须为 HTTP(S) 地址');
  }
  return {
    payload: {
      title: field(input, 'title', 256) || 'Message Pusher',
      description,
      content,
      url,
      to: field(input, 'to', 1024) || field(input, 'openid', 1024),
      render_mode: mode as PushPayload['render_mode'],
    },
    channel: field(input, 'channel', 256),
    async: asyncValue === true || asyncValue === 'true',
    token: field(input, 'token', 512),
  };
}
