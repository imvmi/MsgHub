import { readFile } from 'node:fs/promises';
import WebSocket from 'ws';
const [origin, username, channel, secretFile] = process.argv.slice(2);
if (!origin || !username || !channel || !secretFile)
  throw new Error(
    'Usage: node scripts/client.mjs <https-origin> <username> <channel> <secret-file>',
  );
const base = new URL(origin);
if (
  base.protocol !== 'https:' &&
  !(base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname))
)
  throw new Error('Use HTTPS outside localhost');
const url = new URL(`/api/register_client/${encodeURIComponent(username)}`, base);
url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
url.searchParams.set('channel', channel);
const secret = (await readFile(secretFile, 'utf8')).trim();
let stopped = false,
  socket,
  timer,
  retry;
function connect() {
  socket = new WebSocket(url, {
    headers: { Authorization: `Bearer ${secret}` },
    handshakeTimeout: 10000,
  });
  socket.on('open', () => {
    console.log('Connected.');
    timer = setInterval(() => socket?.ping(), 30000);
  });
  socket.on('message', (data) => console.log(data.toString()));
  socket.on('error', () =>
    console.error('Connection failed; check server, channel and credentials.'),
  );
  socket.on('close', (code) => {
    clearInterval(timer);
    if (code === 4001) {
      console.log('Replaced by another client.');
      stopped = true;
    }
    if (!stopped) retry = setTimeout(connect, 5000);
  });
}
process.on('SIGINT', () => {
  stopped = true;
  clearTimeout(retry);
  clearInterval(timer);
  socket?.terminate();
});
connect();
