// Local server for the contact Worker (see README.md). Never deployed.
//   PORT             default 8787, bound to 127.0.0.1
//   FAKE_CHANNELS=1  Telegram and Brevo are simulated: nothing is sent; the
//                    burst limits of wrangler.toml are simulated in memory
//   FAKE_DB=1        with FAKE_CHANNELS=1: in-memory archive, lost on exit
// Every other variable of the Worker is read from the process environment.
import http from 'node:http';
import { createFakeDb } from './fake-db.mjs';
import worker from './src/index.js';

const port = Number(process.env.PORT) || 8787;
const fake = process.env.FAKE_CHANNELS === '1';

if (fake) {
  const channels = { 'api.telegram.org': 'telegram', 'api.brevo.com': 'brevo' };
  globalThis.fetch = async (url) => {
    const channel = channels[new URL(url).hostname];
    if (!channel) throw new Error('unexpected outgoing request');
    console.log(`${channel} ok`);
    return Response.json({ ok: true }, { status: channel === 'brevo' ? 201 : 200 });
  };
}

// Links to the archive point to this server.
const env = { PUBLIC_BASE_URL: `http://127.0.0.1:${port}`, ...process.env };
if (fake && process.env.FAKE_DB === '1') {
  env.DB = createFakeDb((sql, [token]) => {
    if (sql.includes('limit_alerts')) return;
    const verb = sql.split(' ')[0].toLowerCase();
    if (verb !== 'select') console.log(`archive ${verb} ok`);
    if (verb === 'insert') console.log(`  ${env.PUBLIC_BASE_URL}/api/contact/m/${token}`);
  });
}

// Same contract as the Workers Rate Limiting binding, with fixed windows.
function fakeLimiter(name, limit, periodSeconds) {
  const counters = new Map();
  return {
    async limit({ key }) {
      const slot = `${key}|${Math.floor(Date.now() / (periodSeconds * 1000))}`;
      const count = counters.get(slot) ?? 0;
      if (count >= limit) {
        console.log(`${name} exceeded`);
        return { success: false };
      }
      counters.set(slot, count + 1);
      return { success: true };
    }
  };
}
if (fake) {
  env.RATE_LIMIT = fakeLimiter('RATE_LIMIT', 5, 60);
  env.READ_LIMIT = fakeLimiter('READ_LIMIT', 30, 60);
}

const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    // Cloudflare sets this header; here it can be forced, to play several visitors.
    req.headersDistinct['cf-connecting-ip'] ??= [req.socket.remoteAddress];
    const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
    const request = new Request(new URL(req.url, `http://127.0.0.1:${port}`), {
      method: req.method,
      headers: Object.entries(req.headersDistinct).flatMap(([k, vs]) => vs.map((v) => [k, v])),
      body: hasBody ? Buffer.concat(chunks) : undefined
    });
    const response = await worker.fetch(request, env, { waitUntil() {} });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (err) {
    console.error('dev-server:', err.name);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log(`contact worker on http://127.0.0.1:${port}/api/contact${fake ? ' (fake channels)' : ''}`);
});
