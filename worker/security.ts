import { ApiError } from './errors';

const encoder = new TextEncoder();

export async function hashToken(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export async function equalToken(value: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(value)),
    crypto.subtle.digest('SHA-256', encoder.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export function bearer(request: Request): string {
  const value = request.headers.get('Authorization') ?? '';
  return /^Bearer /i.test(value) ? value.slice(7).trim() : '';
}

export function safeEndpoint(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiError('渠道 URL 无效');
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.hash ||
    (url.port && url.port !== '443') ||
    !hostname.includes('.') ||
    /^[\d.]+$/.test(hostname) ||
    hostname.includes(':') ||
    /(^|\.)(localhost|local|internal|invalid|test)$/.test(hostname)
  ) {
    throw new ApiError('渠道 URL 必须为公共域名的 HTTPS 地址（443 端口），不能含账号、密码或片段');
  }
  return url;
}

export async function hmacBase64(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
}
