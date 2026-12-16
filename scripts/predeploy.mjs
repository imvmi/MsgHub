// Refuses to deploy a config that would leak credentials into plain-text vars or deploy the wrong entry.
import { readFile } from 'node:fs/promises';

const file = process.argv[2] || 'wrangler.jsonc';
const text = await readFile(new URL('../' + file, import.meta.url), 'utf8');
// Strip comments outside strings, then trailing commas, to parse JSONC.
const json = text
  .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str ?? '')
  .replace(/,(\s*[}\]])/g, '$1');
const config = JSON.parse(json);
const errors = [];
if (config.main !== 'worker/index.ts')
  errors.push(`main 必须是 worker/index.ts，当前为 ${config.main}`);
for (const secret of ['ADMIN_PASSWORD', 'ADMIN_TOTP_SECRET']) {
  if (config.vars && secret in config.vars)
    errors.push(`${secret} 不能写在 vars 里，请用 wrangler secret put ${secret} 设置为 Secret`);
}
if (config.keep_vars !== true)
  errors.push('需要 "keep_vars": true，否则部署会删除控制台中的 ADMIN_USERNAME');
if (errors.length) {
  console.error(`${file} 检查未通过：\n- ${errors.join('\n- ')}`);
  process.exit(1);
}
