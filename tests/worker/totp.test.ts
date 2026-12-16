import { describe, expect, it } from 'vitest';
import { totpCode, verifyTotp } from '../../worker/totp';

describe('TOTP', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  it('implements RFC 6238 SHA-1 with six display digits', async () => {
    expect(await totpCode(secret, 59000)).toBe('287082');
    expect(await verifyTotp(secret, '287082', 59000)).toBe(true);
    expect(await verifyTotp(secret, '287082', 119000)).toBe(false);
  });
  it('rejects malformed codes and secrets', async () => {
    expect(await verifyTotp(secret, '12345', 59000)).toBe(false);
    await expect(totpCode('not-base32!', 59000)).rejects.toThrow('Base32');
  });
});
