import {ApiError} from './errors';
import {equalToken,hmacBase64} from './security';

// Production Workers cap WebCrypto PBKDF2 at 100000 (local workerd does not).
const rounds = 100000;
const schemeName = 'pbkdf2-sha256-v2';
const bytes = (value: string) => Uint8Array.from(atob(value), c=>c.charCodeAt(0));
const base64 = (value: Uint8Array) => btoa(String.fromCharCode(...value));
export function validatePassword(password: string): void {
  if(Array.from(password).length<8 || new TextEncoder().encode(password).byteLength>1024) throw new ApiError('密码至少 8 个字符，最多 1024 字节');
}
async function derive(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations},key,256);
  return base64(new Uint8Array(bits));
}
export async function hashPassword(password: string): Promise<string> {
  validatePassword(password);
  const salt=crypto.getRandomValues(new Uint8Array(16));
  return `${schemeName}$${rounds}$${base64(salt)}$${await derive(password,salt,rounds)}`;
}
export async function verifyPassword(password: string, encoded: string | null): Promise<boolean> {
  // Perform the same KDF for nonexistent users to avoid a cheap username timing oracle.
  const [scheme,count,salt,expected,legacyPepper]=(encoded || `${schemeName}$${rounds}$AAAAAAAAAAAAAAAAAAAAAA==$invalid`).split('$');
  if(![schemeName,'pbkdf2-sha256-hmac-v1'].includes(scheme!)||Number(count)!==rounds||!salt||!expected) return false;
  const hash=await derive(password,bytes(salt),Number(count));
  // Migration embeds only the one-way derived legacy verifier material, never the encryption key.
  if(scheme==='pbkdf2-sha256-hmac-v1') return !!legacyPepper&&equalToken(await hmacBase64(legacyPepper,`${salt}:${hash}`),expected);
  return equalToken(hash,expected);
}
