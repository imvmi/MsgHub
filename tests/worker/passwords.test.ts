import { it, expect } from 'vitest';
import { hashPassword, verifyPassword } from '../../worker/passwords';
it('salts password hashes within the production PBKDF2 limit', async () => {
  const a = await hashPassword('password-test-123'),
    b = await hashPassword('password-test-123');
  expect(a.split('$')[1]).toBe('100000');
  expect(a).not.toBe(b);
  expect(a).not.toContain('password-test');
  expect(await verifyPassword('password-test-123', a)).toBe(true);
  expect(await verifyPassword('wrong', a)).toBe(false);
  expect(await verifyPassword('password-test-123', null)).toBe(false);
});
