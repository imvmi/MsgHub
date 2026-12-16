import { randomBytes } from 'node:crypto';
import { appendFile, readFile, writeFile } from 'node:fs/promises';

function base32(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0,
    buffer = 0,
    result = '';
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += alphabet[(buffer >> bits) & 31];
    }
  }
  if (bits) result += alphabet[(buffer << (5 - bits)) & 31];
  return result;
}

const varsFile = new URL('../.dev.vars', import.meta.url);
try {
  await writeFile(
    varsFile,
    [
      'ADMIN_USERNAME="admin"',
      `ADMIN_PASSWORD="${randomBytes(32).toString('hex')}"`,
      `ADMIN_TOTP_SECRET="${base32(randomBytes(20))}"`,
      '',
    ].join('\n'),
    { flag: 'wx', mode: 0o600 },
  );
  console.log('已生成 .dev.vars；密钥只保存在本地文件中。');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  const existing = await readFile(varsFile, 'utf8');
  const missing = [];
  if (!/^ADMIN_USERNAME=/m.test(existing)) missing.push('ADMIN_USERNAME="admin"');
  if (!/^ADMIN_TOTP_SECRET=/m.test(existing))
    missing.push(`ADMIN_TOTP_SECRET="${base32(randomBytes(20))}"`);
  if (missing.length) {
    await appendFile(varsFile, `${existing.endsWith('\n') ? '' : '\n'}${missing.join('\n')}\n`);
    console.log(
      `.dev.vars 已存在；已补充 ${missing.map((line) => line.split('=')[0]).join('、')}。`,
    );
  } else console.log('.dev.vars 已存在，保留原密钥。');
}
