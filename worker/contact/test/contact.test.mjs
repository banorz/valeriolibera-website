import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import vm from 'node:vm';
import { createFakeDb } from '../fake-db.mjs';
import worker, { DETAILS, TYPES, buildPage, escapeHtml, hashIp, splitText } from '../src/index.js';

const ROOT = new URL('../../../', import.meta.url);
const { buildPayload } = createRequire(import.meta.url)('../../../assets/js/contact.js');

const TOKEN = '123456:FAKE-token';
const IP = '203.0.113.7';
const SITE = 'https://www.valeriolibera.it';
const TELEGRAM = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '42' };
const BREVO = { BREVO_API_KEY: 'fake-key', MAIL_FROM: 'site@example.com', MAIL_TO: 'owner@example.com' };
const BOTH = { ...TELEGRAM, ...BREVO };

const VALID = {
  type: 'project', name: 'Mario Rossi', email: 'mario@example.com', phone: '+39 333 1234567',
  message: 'Ciao,\nvorrei un preventivo.',
  details: { stage: 'idea', timing: '1-3-months', budget: 'unknown' }, lang: 'it', hp: ''
};

const realFetch = globalThis.fetch;
const realError = console.error;
let calls, logs, replies;

beforeEach(() => {
  calls = [];
  logs = [];
  replies = { telegram: 200, brevo: 201 };
  console.error = (...args) => logs.push(args.join(' '));
  globalThis.fetch = async (url, init) => {
    const channel = url.startsWith('https://api.telegram.org/') ? 'telegram' : 'brevo';
    calls.push({ channel, url, headers: init.headers, body: JSON.parse(init.body) });
    if (replies[channel] === 'throw') throw new TypeError(`fetch failed: ${url}`);
    return Response.json({}, { status: replies[channel] });
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

// Every response goes through here, so these checks hold for all the tests.
async function call(init, env = BOTH) {
  const background = [];
  const ctx = { waitUntil: (promise) => background.push(promise) };
  const res = await worker.fetch(new Request(`${SITE}/api/contact`, init), env, ctx);
  await Promise.all(background);
  const text = await res.text();
  assert.ok(!text.includes(TOKEN) && !text.includes(BREVO.BREVO_API_KEY), 'secret in response');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  for (const line of logs) {
    for (const secret of [IP, TOKEN, BREVO.BREVO_API_KEY, VALID.name, VALID.email]) {
      assert.ok(!line.includes(secret), 'private data in logs');
    }
  }
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}

const post = (body, { env, headers } = {}) => call({
  method: 'POST',
  headers: { 'content-type': 'application/json', origin: SITE, ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body)
}, env);

const sent = (channel) => calls.find((c) => c.channel === channel);

// ---- HTTP

test('preflight', async () => {
  const r = await call({ method: 'OPTIONS', headers: { origin: SITE, 'access-control-request-method': 'POST' } });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), SITE);
  assert.match(r.headers.get('access-control-allow-methods'), /POST/);
  assert.match(r.headers.get('access-control-allow-headers'), /content-type/);
  assert.equal(r.headers.get('vary'), 'Origin');
});

test('methods other than POST get 405', async () => {
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const r = await call({ method });
    assert.equal(r.status, 405);
    assert.match(r.headers.get('allow'), /POST/);
  }
});

test('foreign origins get 403, also on preflight', async () => {
  for (const origin of ['https://evil.example', 'null', 'http://www.valeriolibera.it', 'https://www.valeriolibera.it.evil.example']) {
    const r = await post(VALID, { headers: { origin } });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get('access-control-allow-origin'), null);
  }
  assert.equal((await call({ method: 'OPTIONS', headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal(calls.length, 0);
});

test('origins: apex, ALLOWED_ORIGINS and no Origin header are accepted', async () => {
  const env = { ...BOTH, ALLOWED_ORIGINS: 'http://localhost:4000, http://127.0.0.1:4000' };
  for (const origin of ['https://valeriolibera.it', 'http://localhost:4000', 'http://127.0.0.1:4000']) {
    const r = await post(VALID, { env, headers: { origin } });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('access-control-allow-origin'), origin);
  }
  const r = await call({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(VALID) });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
});

test('content-type must be application/json', async () => {
  assert.equal((await post(VALID, { headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await post(VALID, { headers: { 'content-type': 'application/json; charset=utf-8' } })).status, 200);
});

test('bodies over 20 KB get 413, measured in bytes and whatever the header says', async () => {
  // 7000 characters, 21000 bytes
  assert.equal((await post({ ...VALID, message: '€'.repeat(7000) })).status, 413);
  assert.equal((await post(VALID, { headers: { 'content-length': '999999' } })).status, 413);
  assert.equal((await post('x'.repeat(20481), { headers: { 'content-length': '10' } })).status, 413);
  assert.equal((await post('x'.repeat(20480))).status, 400); // at the limit: read, but not JSON
  assert.equal(calls.length, 0);
});

test('invalid JSON gets 400', async () => {
  for (const body of ['{oops', '', '[]', 'null', '"x"']) {
    const r = await post(body);
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'invalid_json');
  }
});

// ---- Validation

const many = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => ['k' + 'x'.repeat(i), 'v']));

const INVALID = [
  ['type', undefined], ['type', 'spam'], ['type', 'constructor'], ['type', ['project']],
  ['name', undefined], ['name', '  \n '], ['name', 'x'.repeat(101)], ['name', 5],
  ['email', undefined], ['email', ''], ['email', 'nope'], ['email', 'a@b'], ['email', 'a@b.it, c@d.it'],
  ['email', 'Mario <a@b.it>'], ['email', 'a@b.it\r\nBcc: c@d.it'], ['email', 'a@b.it\n'],
  ['email', `${'x'.repeat(200)}@example.com`],
  ['phone', '1'.repeat(41)], ['phone', 333],
  ['message', undefined], ['message', ' \n '], ['message', 'x'.repeat(5001)],
  ['details', 'x'], ['details', ['x']], ['details', { 'Bad-Key': 'x' }], ['details', { ['k'.repeat(31)]: 'x' }],
  ['details', { stage: 1 }], ['details', { company: 'x'.repeat(201) }], ['details', many(11)],
  ['lang', 'fr'],
  ['elapsed', '3000'], ['elapsed', -1], ['elapsed', {}]
];

for (const [field, value] of INVALID) {
  test(`invalid ${field}: ${JSON.stringify(value)?.slice(0, 40)}`, async () => {
    const r = await post({ ...VALID, [field]: value });
    assert.equal(r.status, 400);
    assert.deepEqual(r.body, { ok: false, error: 'invalid', field });
    assert.equal(calls.length, 0);
  });
}

test('limits are inclusive and optional fields can be missing', async () => {
  const { type, email } = VALID;
  assert.equal((await post({ type, email, name: 'x'.repeat(100), message: 'x'.repeat(5000) })).status, 200);
  assert.equal((await post({ ...VALID, details: many(10), phone: '1'.repeat(40) })).status, 200);
});

test('honeypot: answers ok and sends nothing', async () => {
  const r = await post({ ...VALID, hp: 'http://spam.example' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: true });
  assert.equal(calls.length, 0);
});

// ---- Messages

const CASES = {
  project: [
    { stage: 'specs', timing: 'asap', budget: '2000-5000' },
    ['A che punto sei: Ho già specifiche o design', 'Tempi: Appena possibile', 'Budget indicativo: 2.000–5.000 €']
  ],
  quote: [
    { stage: 'existing', timing: 'no-rush', budget: 'unknown' },
    ['A che punto sei: Esiste già qualcosa da migliorare', 'Tempi: Senza fretta', 'Budget indicativo: Non lo so ancora']
  ],
  consulting: [{ company: 'Acme', topic: 'other' }, ['Azienda: Acme', 'Su cosa: Altro']],
  team: [{ tech: '', commitment: 'project' }, ['Impegno: A progetto']],
  other: [{}, []]
};

for (const [type, [details, lines]] of Object.entries(CASES)) {
  test(`valid request: ${type}`, async () => {
    const r = await post({ ...VALID, type, details });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true });
    assert.equal(calls.length, 2);

    const text = [
      `Nuova richiesta dal sito — ${TYPES[type]}`, '',
      'Nome: Mario Rossi', 'E-mail: mario@example.com', 'Telefono: +39 333 1234567',
      ...lines, '', 'Messaggio:', VALID.message
    ].join('\n');

    const telegram = sent('telegram');
    assert.equal(telegram.url, `https://api.telegram.org/bot${TOKEN}/sendMessage`);
    // deepEqual: no parse_mode
    assert.deepEqual(telegram.body, { chat_id: '42', text, link_preview_options: { is_disabled: true } });

    const brevo = sent('brevo');
    assert.equal(brevo.url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(brevo.headers['api-key'], BREVO.BREVO_API_KEY);
    assert.deepEqual(brevo.body.to, [{ email: BREVO.MAIL_TO }]);
    assert.equal(brevo.body.sender.email, BREVO.MAIL_FROM);
    assert.deepEqual(brevo.body.replyTo, { email: VALID.email, name: VALID.name });
    assert.equal(brevo.body.subject, `[${TYPES[type]}] Mario Rossi`);
    assert.equal(brevo.body.textContent, text);
  });
}

test('English requests say so; unknown codes and fields are printed raw', async () => {
  await post({ ...VALID, lang: 'en', details: { stage: 'toString', constructor: 'x' } });
  const { text } = sent('telegram').body;
  assert.match(text, /^Lingua: inglese$/m);
  assert.match(text, /^A che punto sei: toString$/m);
  assert.match(text, /^constructor: x$/m);
});

test('control characters and line breaks cannot forge lines', async () => {
  const r = await post({
    ...VALID,
    name: 'Mario\r\nBcc: x@y.it\u0000\u202e',
    phone: '1\n2',
    details: { company: 'Acme\nE-mail: x@y.it' },
    message: 'uno\r\ndue\u0007\u001b[0m\ttre'
  });
  assert.equal(r.status, 200);
  const { text } = sent('telegram').body;
  assert.match(text, /^Nome: Mario Bcc: x@y\.it$/m);
  assert.match(text, /^Telefono: 1 2$/m);
  assert.match(text, /^Azienda: Acme E-mail: x@y\.it$/m);
  assert.ok(text.endsWith('\nuno\ndue [0m tre'));
  assert.equal(sent('brevo').body.subject, '[Progetto] Mario Bcc: x@y.it');
  assert.equal(sent('brevo').body.replyTo.name, 'Mario Bcc: x@y.it');
});

// Checks limit and markers of the Telegram parts, returns the rejoined text.
function joinParts() {
  const texts = calls.filter((c) => c.channel === 'telegram').map((c) => c.body.text);
  return texts.map((text, i) => {
    assert.ok(text.length <= 4096);
    assert.ok(text.isWellFormed(), 'split inside a surrogate pair');
    if (i === 0) return text;
    const marker = `(${i + 1}/${texts.length})\n`;
    assert.ok(text.startsWith(marker));
    return text.slice(marker.length);
  }).join('');
}

const LONG = {
  lines: 'Una riga di testo.\n'.repeat(300).slice(0, 5000),
  words: 'parola '.repeat(800).slice(0, 5000),
  unbroken: 'x'.repeat(5000),
  emoji: '😀'.repeat(2500),
  'emoji, odd offset': 'x' + '😀'.repeat(2499)
};

for (const [kind, raw] of Object.entries(LONG)) {
  test(`5000-character message sent in parts, nothing lost: ${kind}`, async () => {
    const message = raw.trim();
    assert.equal((await post({ ...VALID, message }, { env: TELEGRAM })).status, 200);
    assert.equal(calls.length, 2);
    const whole = joinParts();
    assert.ok(whole.startsWith('Nuova richiesta dal sito'));
    assert.ok(whole.endsWith(`\nMessaggio:\n${message}`));
    const end = calls[0].body.text.at(-1);
    if (kind === 'lines') assert.equal(end, '\n');
    if (kind === 'words') assert.equal(end, ' ');
  });
}

test('three parts, sent one at a time and in order', async () => {
  let inFlight = 0;
  const mock = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    assert.equal(++inFlight, 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight -= 1;
    return mock(...args);
  };
  // Ten long details plus line breaks placed so that the cuts come early
  const message = `${'a'.repeat(2100)}\n${'b'.repeat(2500)}\n${'c'.repeat(397)}`;
  const details = Object.fromEntries([...'abcdefghij'].map((k) => [k.repeat(30), 'v'.repeat(200)]));
  assert.equal((await post({ ...VALID, details, message }, { env: TELEGRAM })).status, 200);
  assert.equal(calls.length, 3);
  assert.ok(joinParts().endsWith(message));
});

test('splitText: limit, separators, surrogate pairs', () => {
  assert.deepEqual(splitText('abc', 3), ['abc']);
  assert.deepEqual(splitText('aaa bb\nc d', 8), ['aaa bb\n', 'c d']);
  assert.deepEqual(splitText('aaaa bbbb', 8), ['aaaa ', 'bbbb']);
  assert.deepEqual(splitText('a bbbbbbbb', 8), ['a bbbbbb', 'bb']);
  assert.deepEqual(splitText('a😀😀', 4), ['a😀', '😀']);
});

test('if a later part fails, so does the channel', async () => {
  const mock = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    replies.telegram = calls.length === 0 ? 200 : 429;
    return mock(...args);
  };
  const r = await post({ ...VALID, message: 'x'.repeat(5000) }, { env: TELEGRAM });
  assert.equal(r.status, 502);
  assert.deepEqual(r.body, { ok: false, error: 'delivery_failed' });
  assert.equal(calls.length, 2);
  assert.deepEqual(logs, ['contact: telegram failed (HTTP 429)']);
});

test('Brevo gets the whole text in one e-mail; replyTo name within its limit', async () => {
  const message = 'x'.repeat(5000);
  await post({ ...VALID, message, name: 'n'.repeat(100) }, { env: BREVO });
  assert.equal(calls.length, 1);
  assert.ok(sent('brevo').body.textContent.endsWith(message));
  assert.equal(sent('brevo').body.replyTo.name.length, 70);
});

// ---- Channels

test('one channel is enough', async () => {
  replies.telegram = 500;
  assert.equal((await post(VALID)).status, 200);
  assert.deepEqual(logs, ['contact: telegram failed (HTTP 500)']);
  replies = { telegram: 200, brevo: 'throw' };
  assert.equal((await post(VALID)).status, 200);
});

test('all channels failing gets 502', async () => {
  replies = { telegram: 'throw', brevo: 401 };
  const r = await post(VALID);
  assert.equal(r.status, 502);
  assert.deepEqual(r.body, { ok: false, error: 'delivery_failed' });
  assert.deepEqual(logs.sort(), ['contact: brevo failed (HTTP 401)', 'contact: telegram failed (no response)']);
});

test('only fully configured channels are used', async () => {
  assert.equal((await post(VALID, { env: { ...TELEGRAM, BREVO_API_KEY: 'k', MAIL_FROM: '', MAIL_TO: '' } })).status, 200);
  assert.deepEqual(calls.map((c) => c.channel), ['telegram']);
  calls = [];
  assert.equal((await post(VALID, { env: BREVO })).status, 200);
  assert.deepEqual(calls.map((c) => c.channel), ['brevo']);
});

test('nothing configured gets 500', async () => {
  for (const env of [{}, { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '' }]) {
    const r = await post(VALID, { env });
    assert.equal(r.status, 500);
    assert.deepEqual(r.body, { ok: false, error: 'not_configured' });
  }
  assert.equal(calls.length, 0);
});

// ---- Archive

// env with a database, plus the list of the statements it receives
function withDb(env = TELEGRAM, onQuery = () => {}) {
  const queries = [];
  const DB = createFakeDb((sql, values) => {
    queries.push({ sql, values, sentBefore: calls.length });
    onQuery(sql);
  });
  const rows = () => DB.sqlite.prepare('SELECT * FROM messages ORDER BY id').all();
  return { env: { ...env, DB }, queries, rows };
}

const LINK = /https:\/\/www\.valeriolibera\.it\/api\/contact\/m\/([0-9a-f]{32})$/;

test('archive: stored before notifying, then marked as notified', async () => {
  const { env, queries, rows } = withDb();
  assert.equal((await post(VALID, { env })).status, 200);

  assert.deepEqual(queries.map((q) => [q.sql.split(' ')[0], q.sentBefore]), [['SELECT', 0], ['INSERT', 0], ['UPDATE', 1]]);
  assert.equal(queries[1].values.at(-2), 0); // notified
  for (const { sql } of queries) {
    for (const value of [VALID.name, VALID.email, VALID.phone, VALID.message, 'project', 'idea']) {
      assert.ok(!sql.includes(value));
    }
  }

  const [row] = rows();
  assert.equal(rows().length, 1);
  assert.equal(row.notified, 1);
  assert.equal(new Date(row.created_at).toISOString(), row.created_at);
  for (const key of ['type', 'lang', 'name', 'email', 'phone', 'message']) assert.equal(row[key], VALID[key]);
  assert.deepEqual(JSON.parse(row.details), VALID.details);
});

test('archive: the full message is stored', async () => {
  const { env, rows } = withDb();
  await post({ ...VALID, message: LONG.emoji }, { env });
  assert.equal(rows()[0].message, LONG.emoji);
});

test('archive: failed or missing channels leave notified = 0 and the same errors', async () => {
  replies.telegram = 500;
  const failing = withDb();
  assert.equal((await post(VALID, { env: failing.env })).status, 502);
  assert.deepEqual(failing.rows().map((r) => r.notified), [0]);

  const none = withDb({});
  assert.equal((await post(VALID, { env: none.env })).body.error, 'not_configured');
  assert.deepEqual(none.rows().map((r) => r.notified), [0]);
});

test('archive: honeypot and invalid requests are not stored', async () => {
  const { env, queries } = withDb();
  await post({ ...VALID, hp: 'x' }, { env });
  await post({ ...VALID, email: 'nope' }, { env });
  assert.equal(queries.length, 0);
});

test('archive: a failing insert falls back to the full split text', async () => {
  const { env, queries } = withDb(TELEGRAM, (sql) => { if (sql.startsWith('INSERT')) throw new Error(`boom ${VALID.email}`); });
  const message = 'x'.repeat(5000);
  assert.equal((await post({ ...VALID, message }, { env })).status, 200);
  assert.deepEqual(logs, ['archive failed']);
  assert.equal(queries.length, 2);
  assert.equal(calls.length, 2);
  assert.ok(joinParts().endsWith(message));
});

test('archive: a database that hangs does not block the request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hang = () => { queueMicrotask(() => t.mock.timers.tick(3000)); return new Promise(() => {}); };
  const DB = { prepare: () => ({ bind: () => ({ run: hang, first: hang }) }) };
  assert.equal((await post(VALID, { env: { ...TELEGRAM, DB } })).status, 200);
  assert.deepEqual(logs, ['limit check failed', 'archive failed']);
});

test('archive: a failing update changes nothing for the visitor', async () => {
  const { env } = withDb(TELEGRAM, (sql) => { if (sql.startsWith('UPDATE')) throw new Error('boom'); });
  assert.equal((await post(VALID, { env })).status, 200);
  assert.deepEqual(logs, ['archive failed']);
});

test('README queries work on the real schema', async () => {
  const { env, rows } = withDb();
  await post(VALID, { env });
  await post(VALID, { env });
  const old = new Date(Date.now() - 400 * 86400e3).toISOString();
  env.DB.sqlite.prepare('UPDATE messages SET created_at = ?, notified = 0 WHERE id = 1').run(old);
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const [select, remove] = [...readme.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]);
  assert.deepEqual(env.DB.sqlite.prepare(select).all().map((r) => r.id), [1]);
  env.DB.sqlite.exec(remove);
  assert.deepEqual(rows().map((r) => r.id), [2]);
});

// ---- Telegram preview

test('preview: up to 1024 characters whole, beyond that cut, always one message', async () => {
  const cases = [
    ['x'.repeat(1024), 'x'.repeat(1024), 'Archivio'],
    ['x'.repeat(1025), `${'x'.repeat(1024)}…`, 'Messaggio completo'],
    [`${'x'.repeat(1000)} ${'y'.repeat(100)}`, `${'x'.repeat(1000)}…`, 'Messaggio completo'],
    [`${'x'.repeat(1000)}\nyy ${'y'.repeat(100)}`, `${'x'.repeat(1000)}…`, 'Messaggio completo'],
    [`x ${'y'.repeat(1100)}`, `x ${'y'.repeat(1022)}…`, 'Messaggio completo'], // space too far back
    [`x${'😀'.repeat(600)}`, `x${'😀'.repeat(511)}…`, 'Messaggio completo']
  ];
  for (const [message, shown, label] of cases) {
    calls = [];
    const { env, rows } = withDb();
    await post({ ...VALID, message }, { env });
    assert.equal(calls.length, 1);
    const { text } = sent('telegram').body;
    assert.ok(text.isWellFormed());
    assert.match(text, LINK);
    assert.ok(text.endsWith(`\n\nMessaggio:\n${shown}\n\n${label}: ${text.match(LINK)[0]}`));
    assert.equal(rows()[0].token, text.match(LINK)[1]);
  }
});

test('preview: the largest valid request still fits in one message', async () => {
  const { env } = withDb();
  const details = Object.fromEntries([...'abcdefghij'].map((k) => [k.repeat(30), 'v'.repeat(200)]));
  const r = await post({
    type: 'consulting', name: 'n'.repeat(100), email: `${'e'.repeat(188)}@example.com`,
    phone: '1'.repeat(40), message: 'x'.repeat(5000), details, lang: 'en'
  }, { env });
  assert.equal(r.status, 200);
  assert.equal(calls.length, 1);
  assert.ok(sent('telegram').body.text.length <= 4096);
});

test('tokens differ; PUBLIC_BASE_URL sets the origin; Brevo gets full text and link', async () => {
  const { env, rows } = withDb({ ...BOTH, LIMIT_HOUR: '99', PUBLIC_BASE_URL: 'http://127.0.0.1:8787/' });
  const message = 'x'.repeat(5000);
  for (let i = 0; i < 20; i++) await post({ ...VALID, message }, { env });
  const tokens = rows().map((r) => r.token);
  assert.equal(new Set(tokens).size, 20);
  assert.ok(tokens.every((token) => /^[0-9a-f]{32}$/.test(token)));
  const link = `http://127.0.0.1:8787/api/contact/m/${tokens[0]}`;
  assert.ok(sent('telegram').body.text.endsWith(link));
  assert.ok(sent('brevo').body.textContent.endsWith(`${message}\n\nArchivio: ${link}`));
});

// ---- Reading page

async function page(path, env, init) {
  const res = await worker.fetch(new Request(SITE + path, init), env, {});
  return { status: res.status, headers: res.headers, body: await res.text() };
}

const HOSTILE = {
  ...VALID, name: `<b>"A" & 'B'</b>`, message: 'uno\n<script>alert(1)</script> &amp;',
  details: { stage: 'idea', company: '<img src=x>', constructor: '"' }
};

test('page: shows the whole request, escaped, with the security headers', async () => {
  const { env, rows } = withDb();
  await post(HOSTILE, { env });
  const path = `/api/contact/m/${rows()[0].token}`;
  const r = await page(path, env, { headers: { origin: SITE } });
  assert.equal(r.status, 200);
  for (const text of [
    '<h1>Progetto</h1>',
    '&lt;b&gt;&quot;A&quot; &amp; &#39;B&#39;&lt;/b&gt;',
    '<a href="mailto:mario@example.com">mario@example.com</a>',
    '<dt>A che punto sei</dt><dd>Solo un&#39;idea</dd>',
    '<dt>Azienda</dt><dd>&lt;img src=x&gt;</dd>',
    '<div class="message">uno\n&lt;script&gt;alert(1)&lt;/script&gt; &amp;amp;</div>'
  ]) assert.ok(r.body.includes(text), text);
  assert.doesNotMatch(r.body, /<script|<img|<b>|src=["']|url\(/);

  const h = (name) => r.headers.get(name);
  assert.equal(h('content-type'), 'text/html; charset=utf-8');
  assert.equal(h('cache-control'), 'no-store');
  assert.equal(h('x-robots-tag'), 'noindex, nofollow');
  assert.equal(h('referrer-policy'), 'no-referrer');
  assert.equal(h('x-content-type-options'), 'nosniff');
  assert.match(h('content-security-policy'), /^default-src 'none'; style-src 'unsafe-inline'/);
  assert.equal(h('access-control-allow-origin'), null);

  assert.equal((await page(path, env, { method: 'HEAD' })).status, 200);
  env.DB.sqlite.exec('DELETE FROM messages');
  assert.equal((await page(path, env)).status, 404);
});

test('page: only a valid address becomes a link, and it cannot add mail headers', () => {
  const row = { ...VALID, created_at: '2026-12-22T10:00:00.000Z', details: '{}' };
  assert.match(buildPage(row), /22 dicembre 2026/);
  assert.doesNotMatch(buildPage({ ...row, email: 'javascript:alert(1)' }), /<a /);
  assert.doesNotMatch(buildPage({ ...row, email: '"><script>@x.it' }), /<a |<script/);
  assert.match(buildPage({ ...row, email: 'a?bcc=b&c@example.com' }), /href="mailto:a%3Fbcc%3Db%26c@example\.com"/);
  assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
});

test('page: the same 404 for unknown, malformed or too long tokens and without DB', async () => {
  const { env, queries, rows } = withDb();
  await post(VALID, { env });
  const { token } = rows()[0];
  queries.length = 0;
  const results = [await page(`/api/contact/m/${'0'.repeat(32)}`, env)];
  assert.equal(queries.length, 1);
  for (const bad of ['', 'x', token.slice(1), `${token}0`, `${token}/`, `${token}%0a`, 'Z'.repeat(32), "' OR 1=1 --"]) {
    results.push(await page(`/api/contact/m/${bad}`, env));
  }
  assert.equal(queries.length, 1); // malformed tokens never reach the database
  results.push(await page(`/api/contact/m/${token}`, TELEGRAM));
  for (const r of results) {
    assert.equal(r.status, 404);
    assert.equal(r.body, results[0].body);
    assert.deepEqual([...r.headers], [...results[0].headers]);
  }
});

test('page: 405 for other methods, 503 if the database fails', async () => {
  const { env } = withDb(TELEGRAM, () => { throw new Error('boom'); });
  const path = `/api/contact/m/${'0'.repeat(32)}`;
  for (const method of ['POST', 'DELETE', 'OPTIONS']) {
    const r = await page(path, env, { method });
    assert.equal(r.status, 405);
    assert.equal(r.headers.get('allow'), 'GET, HEAD');
  }
  assert.equal((await page(path, env)).status, 503);
  assert.deepEqual(logs, ['archive failed']);
});

test('other paths get 404', async () => {
  for (const path of ['/', '/api', '/api/contact/', '/api/contact/m', '/api/contactx', '/api/contact/x']) {
    for (const method of ['GET', 'POST']) assert.equal((await page(path, BOTH, { method })).status, 404);
  }
  assert.equal(calls.length, 0);
});

// ---- Limits

// Stub of the rate limiting binding: accepts the first max calls per key.
function limiter(max) {
  const counts = {};
  return { counts, limit: async ({ key }) => ({ success: (counts[key] = (counts[key] ?? 0) + 1) <= max }) };
}

const from = (ip, env, body = VALID) => post(body, { env, headers: { 'cf-connecting-ip': ip } });
const RATE_LIMITED = { ok: false, error: 'rate_limited' };
const START = Date.parse('2026-12-22T10:00:00Z');
const MINUTE = 60e3;

test('burst limit: 429 before parsing and before any database access, per IP', async () => {
  const { env, queries } = withDb({ ...TELEGRAM, RATE_LIMIT: limiter(1) });
  assert.equal((await from(IP, env)).status, 200);
  queries.length = 0;
  calls = [];
  for (const body of [VALID, '{oops']) {
    const r = await from(IP, env, body);
    assert.equal(r.status, 429);
    assert.deepEqual(r.body, RATE_LIMITED);
    assert.equal(r.headers.get('retry-after'), '60');
    assert.equal(r.headers.get('access-control-allow-origin'), SITE);
  }
  assert.equal(queries.length + calls.length, 0);
  assert.equal((await from('198.51.100.1', env)).status, 200);
});

test('burst limit: a failing binding lets the request through', async () => {
  const RATE_LIMIT = { limit: async () => { throw new Error('boom'); } };
  assert.equal((await from(IP, { ...TELEGRAM, RATE_LIMIT })).status, 200);
  assert.deepEqual(logs, ['limit check failed']);
});

test('burst limit on the reading page', async () => {
  const { env, queries } = withDb({ ...TELEGRAM, READ_LIMIT: limiter(2) });
  const get = () => page(`/api/contact/m/${'0'.repeat(32)}`, env, { headers: { 'cf-connecting-ip': IP } });
  assert.equal((await get()).status, 404);
  assert.equal((await get()).status, 404);
  const r = await get();
  assert.equal(r.status, 429);
  assert.match(r.headers.get('content-type'), /^text\/plain/);
  assert.equal(queries.length, 2);
});

test('elapsed: too fast is dropped like the honeypot, otherwise accepted', async () => {
  const { env, rows } = withDb();
  for (const elapsed of [0, 100, 2499]) {
    const r = await post({ ...VALID, elapsed }, { env });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true });
  }
  assert.equal(calls.length + rows().length, 0);
  for (const elapsed of [2500, 3000, undefined, null]) {
    assert.equal((await post({ ...VALID, elapsed }, { env })).status, 200);
  }
  assert.equal(calls.length, 4);
  assert.equal(rows().length, 4);
});

test('per-IP cap: 5 per UTC day, no alert', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-22T23:50:00Z') });
  const { env, rows } = withDb();
  for (let i = 0; i < 5; i++) assert.equal((await from(IP, env)).status, 200);
  calls = [];
  const r = await from(IP, env);
  assert.equal(r.status, 429);
  assert.deepEqual(r.body, RATE_LIMITED);
  assert.equal(calls.length, 0);
  assert.equal(rows().length, 5);
  assert.equal((await from('198.51.100.1', env)).status, 200);
  t.mock.timers.tick(10 * MINUTE); // 00:00 of the next day
  assert.equal((await from(IP, env)).status, 200);
});

test('hourly cap: 10 in a rolling hour, one alert per UTC day', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const { env, rows } = withDb();
  for (let i = 0; i < 10; i++) {
    assert.equal((await from(`198.51.100.${i}`, env)).status, 200);
    t.mock.timers.tick(MINUTE);
  }
  calls = [];
  for (let i = 0; i < 3; i++) {
    const r = await from(IP, env);
    assert.equal(r.status, 429);
    assert.deepEqual(r.body, RATE_LIMITED);
  }
  assert.equal(rows().length, 10);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.chat_id, '42');
  // first message at 10:00 UTC, so a place is free at 11:00 UTC, 12:00 in Rome
  assert.match(calls[0].body.text, /^Limite di messaggi raggiunto sul modulo contatti: 10 in un'ora, .* fino a: 22\/12\/26, 12:00\./);

  t.mock.timers.setTime(START + 60 * MINUTE - 1);
  assert.equal((await from(IP, env)).status, 429);
  t.mock.timers.setTime(START + 60 * MINUTE);
  assert.equal((await from(IP, env)).status, 200);
  assert.equal((await from(IP, env)).status, 429);
  assert.equal(calls.length, 2); // the accepted message, no second alert
});

test('daily cap: 30 in 24 rolling hours, alert again the next UTC day', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: START });
  const { env } = withDb();
  for (let i = 0; i < 30; i++) {
    assert.equal((await from(`198.51.100.${i}`, env)).status, 200);
    t.mock.timers.tick(10 * MINUTE);
  }
  calls = [];
  assert.equal((await from(IP, env)).status, 429);
  assert.match(calls[0].body.text, /: 30 in 24 ore, .* fino a: 23\/12\/26, 11:00\./);
  t.mock.timers.setTime(START + 24 * 60 * MINUTE - 1);
  assert.equal((await from(IP, env)).status, 429);
  assert.equal(calls.length, 2);
  t.mock.timers.setTime(START + 24 * 60 * MINUTE);
  assert.equal((await from(IP, env)).status, 200);
});

test('caps come from the environment; invalid values mean the default', async () => {
  const count = async (LIMIT_IP_DAY) => {
    const { env } = withDb({ ...TELEGRAM, LIMIT_IP_DAY });
    let accepted = 0;
    while (accepted < 9 && (await from(IP, env)).status === 200) accepted += 1;
    return accepted;
  };
  assert.equal(await count('2'), 2);
  assert.equal(await count(3), 3);
  for (const bad of ['', '0', '-1', '2.5', 'abc', undefined]) assert.equal(await count(bad), 5);
});

test('a failing count accepts the message; a failing alert does not change the 429', async () => {
  const count = withDb(TELEGRAM, (sql) => { if (sql.startsWith('SELECT COUNT')) throw new Error(IP); });
  assert.equal((await from(IP, count.env)).status, 200);
  assert.deepEqual(logs, ['limit check failed']);
  assert.equal(count.rows().length, 1);

  logs = [];
  const alert = withDb({ ...TELEGRAM, LIMIT_HOUR: '1' }, (sql) => { if (sql.includes('limit_alerts')) throw new Error(IP); });
  await from(IP, alert.env);
  assert.equal((await from(IP, alert.env)).status, 429);
  assert.deepEqual(logs, ['limit alert failed']);
});

test('the alert does not delay the response', async () => {
  const { env } = withDb({ ...TELEGRAM, LIMIT_HOUR: '1' });
  await from(IP, env);
  // Also waits for the alert to start: later it would find the real fetch.
  let started;
  const alertSent = new Promise((resolve) => { started = resolve; });
  globalThis.fetch = () => { started(); return new Promise(() => {}); };
  const request = new Request(`${SITE}/api/contact`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(VALID)
  });
  assert.equal((await worker.fetch(request, env)).status, 429); // also without ctx
  await alertSent;
});

test('the IP is only stored as a daily hash', async () => {
  const { env, queries, rows } = withDb({ ...TELEGRAM, IP_HASH_SALT: 's' });
  await from(IP, env);
  assert.ok(!JSON.stringify(queries).includes(IP));
  assert.ok(!JSON.stringify(calls).includes(IP));
  assert.match(rows()[0].ip_hash, /^[0-9a-f]{64}$/);

  const day = new Date('2026-12-22T00:00:00Z');
  const base = await hashIp(IP, day, 's');
  assert.equal(await hashIp(IP, new Date('2026-12-22T23:59:59Z'), 's'), base);
  assert.notEqual(await hashIp(IP, new Date('2026-12-23T00:00:00Z'), 's'), base);
  assert.notEqual(await hashIp(IP, day, 'other'), base);
  assert.notEqual(await hashIp(IP, day), base);
});

test('migration 002 turns the first schema into schema.sql', () => {
  const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  const describe = (...scripts) => {
    const db = new DatabaseSync(':memory:');
    for (const sql of scripts) db.exec(sql);
    const names = db.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all();
    return JSON.stringify([names, ...names.map(({ type, name }) =>
      db.prepare(`PRAGMA ${type === 'table' ? 'table_info' : 'index_info'}(${name})`).all())]);
  };
  const first = `CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL, type TEXT NOT NULL, lang TEXT NOT NULL, name TEXT NOT NULL, email TEXT NOT NULL,
    phone TEXT NOT NULL, details TEXT NOT NULL, message TEXT NOT NULL, notified INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX messages_created_at ON messages (created_at);`;
  assert.equal(describe(first, read('migrations/002_limits.sql')), describe(read('schema.sql')));
});

// ---- contact.js in a minimal fake page

async function submitForm(status) {
  const attrs = (o) => ({ getAttribute: (k) => o[k] ?? null });
  const statusLine = { ...attrs({ 'data-sent': 'SENT', 'data-failed': 'FAILED', 'data-limited': 'LIMITED' }), textContent: '' };
  const radio = {
    ...attrs({ 'data-subject': 'Altro' }), value: 'other', addEventListener() {},
    parentNode: { querySelector: () => ({ textContent: 'Altro' }) }
  };
  const button = { disabled: false };
  const fields = { name: 'Ada', email: 'ada@example.com', phone: '', message: 'Ciao', website: '' };
  let submit, body;
  let resets = 0;
  const form = {
    ...attrs({ 'data-endpoint': '/api/contact' }),
    querySelectorAll: (q) => (q === 'input[name="type"]' ? [radio] : []),
    querySelector: (q) => ({
      '.form-status': statusLine, 'button[type="submit"]': button,
      'input[name="type"]:checked': radio, '.form-choice': attrs({ 'data-label': 'x' })
    })[q] ?? null,
    elements: { namedItem: (n) => ({ value: fields[n] }) },
    addEventListener: (_, fn) => { submit = fn; },
    reportValidity: () => true,
    reset: () => { resets += 1; }
  };
  vm.runInNewContext(readFileSync(new URL('assets/js/contact.js', ROOT), 'utf8'), {
    document: { getElementById: (id) => (id === 'contact-form' ? form : null), documentElement: attrs({ lang: 'it' }) },
    performance: { now: () => 3000.4 },
    fetch: async (url, init) => { body = JSON.parse(init.body); return new Response('{}', { status }); }
  });
  submit({ preventDefault() {} });
  await new Promise((resolve) => setTimeout(resolve, 5));
  return { text: statusLine.textContent, resets, body, disabled: button.disabled };
}

test('contact.js: 429 has its own message and keeps the form', async () => {
  const limited = await submitForm(429);
  assert.equal(limited.text, 'LIMITED');
  assert.equal(limited.resets, 0);
  assert.equal(limited.disabled, false);
  assert.equal(limited.body.elapsed, 3000);
  const ok = await submitForm(200);
  assert.deepEqual([ok.text, ok.resets], ['SENT', 1]);
  const failed = await submitForm(502);
  assert.deepEqual([failed.text, failed.resets], ['FAILED', 0]);
});

// ---- Alignment with the site

test('labels match the options of contact.html and the texts of _i18n/it.yml', () => {
  const html = readFileSync(new URL('contact.html', ROOT), 'utf8');
  const yml = readFileSync(new URL('_i18n/it.yml', ROOT), 'utf8').split(/^contact:$/m)[1];
  const t = (key) => yml.match(new RegExp(`^  ${key}: "(.*)"$`, 'm'))[1];

  const types = [...html.matchAll(/name="type" value="(\w+)" data-subject="{% t contact\.(\w+) %}"/g)];
  assert.deepEqual(Object.fromEntries(types.map(([, code, key]) => [code, t(key)])), TYPES);

  const found = {};
  for (const [, group] of html.matchAll(/<fieldset class="form-cond"([\s\S]*?)<\/fieldset>/g)) {
    for (const [, name, key, rest] of group.matchAll(/ name="(\w+)"[^>]*data-label="{% t contact\.(\w+) %}"[^>]*>([\s\S]*?)<\/div>/g)) {
      found[name] = { label: t(key).replace(/\?$/, '') };
      const options = [...rest.matchAll(/<option value="([^"]+)">{% t contact\.(\w+) %}/g)];
      if (options.length) found[name].options = Object.fromEntries(options.map(([, code, k]) => [code, t(k)]));
    }
  }
  assert.deepEqual(found, DETAILS);
});

test('accepts what contact.js builds', async () => {
  const payload = buildPayload({
    type: 'team', name: 'Ada', email: 'ada@example.com', phone: '', message: 'Hi', lang: 'en', hp: '', elapsed: 9000,
    details: [{ name: 'tech', value: '' }, { name: 'commitment', value: 'full-time' }]
  });
  assert.equal((await post(payload)).status, 200);
  assert.match(sent('telegram').body.text, /^Impegno: Full-time$/m);
  assert.doesNotMatch(sent('telegram').body.text, /Telefono|Tecnologie/);
});
