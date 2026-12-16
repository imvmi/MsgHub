import { ApiError } from './errors';

const encoder = new TextEncoder();
const period = 30,
  digits = 6;

function decodeBase32(value: string): Uint8Array {
  const normalized = value.toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');
  if (normalized.length < 16 || !/^[A-Z2-7]+$/.test(normalized))
    throw new ApiError('ADMIN_TOTP_SECRET 必须是有效的 Base32 密钥', 503);
  const output = new Uint8Array(Math.floor((normalized.length * 5) / 8));
  let bits = 0,
    buffer = 0,
    offset = 0;
  for (const character of normalized) {
    const index = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(character);
    buffer = (buffer << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      output[offset++] = (buffer >> bits) & 255;
    }
  }
  return output;
}

export async function totpCode(secret: string, time = Date.now()): Promise<string> {
  if (!secret) throw new ApiError('请先配置 ADMIN_TOTP_SECRET', 503);
  const counter = Math.floor(time / 1000 / period),
    message = new Uint8Array(8);
  new DataView(message.buffer).setBigUint64(0, BigInt(counter));
  const key = await crypto.subtle.importKey(
    'raw',
    decodeBase32(secret),
    { name: 'HMAC', hash: 'SHA-1' },
    false,
    ['sign'],
  );
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, message));
  const offset = digest[digest.length - 1]! & 15;
  const value =
    ((digest[offset]! & 127) << 24) |
    (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) |
    digest[offset + 3]!;
  return (value % 10 ** digits).toString().padStart(digits, '0');
}

export async function verifyTotp(
  secret: string,
  code: string,
  time = Date.now(),
): Promise<boolean> {
  if (!/^\d{6}$/.test(code)) return false;
  // One adjacent time step on either side tolerates ordinary device clock skew.
  for (const drift of [-1, 0, 1]) {
    const expected = await totpCode(secret, time + drift * period * 1000);
    const [a, b] = [encoder.encode(code), encoder.encode(expected)];
    if (crypto.subtle.timingSafeEqual(a, b)) return true;
  }
  return false;
}
