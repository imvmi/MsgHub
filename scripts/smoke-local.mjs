import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';

// Only local, built-in none sends; never contacts a real notification provider.
const base = 'http://localhost:8787';
const vars = Object.fromEntries(
  (await readFile(new URL('../.dev.vars', import.meta.url), 'utf8'))
    .split('\n')
    .filter((line) => /^[A-Z_]+=/.test(line))
    .map((line) => {
      const index = line.indexOf('=');
      return [line.slice(0, index), JSON.parse(line.slice(index + 1))];
    }),
);
const headers = { 'Content-Type': 'application/json' };
const admin = { Authorization: `Bearer ${vars.ADMIN_PASSWORD}` };
assert.equal((await fetch(`${base}/api/status`)).status, 200);

const sync = await (
  await fetch(`${base}/push/admin`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ channel: 'none', description: 'local synchronous smoke test' }),
  })
).json();
assert.equal(sync.success, true);
assert.equal(sync.status, 2);
const asyncMessage = await (
  await fetch(`${base}/push/admin`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      channel: 'none',
      description: 'local asynchronous smoke test',
      async: true,
    }),
  })
).json();
assert.equal(asyncMessage.success, true);
assert.equal(asyncMessage.queued, true);
let status;
for (let i = 0; i < 30; i++) {
  status = await (
    await fetch(`${base}/api/message/status/${asyncMessage.uuid}`, { headers: admin })
  ).json();
  if (status.data === 2) break;
  await setTimeout(250);
}
assert.equal(status.data, 2, 'Local queue consumer should finish the async message');
console.log(
  'Local smoke passed: health, authentication, D1 persistence, synchronous send, real local Queue consumer.',
);
