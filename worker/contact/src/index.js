// Contact form backend (Cloudflare Worker, no dependencies).
// Receives the JSON POST sent by assets/js/contact.js and notifies the site
// owner on Telegram and, optionally, by e-mail through Brevo. With a D1
// database bound as DB it also archives each request: Telegram then gets a
// preview with a link to the full text, served by this same Worker.
// Privacy: never log message content, names, e-mails or secrets.

const SITE_ORIGINS = ['https://www.valeriolibera.it', 'https://valeriolibera.it'];
const FORM_PATH = '/api/contact';
const READ_PREFIX = `${FORM_PATH}/m/`;
const DEFAULT_BASE_URL = 'https://www.valeriolibera.it';
const MAX_BODY_BYTES = 20 * 1024;
const CHANNEL_TIMEOUT_MS = 8000;
const ARCHIVE_TIMEOUT_MS = 3000;

// A person needs longer than this to fill in the form.
const MIN_ELAPSED_MS = 2500;

// Accepted messages, counted on the archive. Overridable in wrangler.toml.
const DEFAULT_LIMITS = { LIMIT_IP_DAY: 5, LIMIT_HOUR: 10, LIMIT_DAY: 30 };
const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

// The Bot API accepts 4096 characters per message; longer texts are sent in
// several parts. Counting UTF-16 units is the strictest reading of the limit,
// and the margin leaves room for the "(2/3)" marker.
const TELEGRAM_PART = 4000;
const PREVIEW_MAX = 1024;
const BREVO_NAME_MAX = 70;

export const TYPES = {
  project: 'Progetto',
  quote: 'Preventivo',
  consulting: 'Consulenza',
  team: 'Team',
  other: 'Altro'
};

// Field names and option codes of contact.html, with the Italian texts of
// _i18n/it.yml (a test checks that they stay aligned).
export const DETAILS = {
  stage: {
    label: 'A che punto sei',
    options: {
      idea: "Solo un'idea",
      specs: 'Ho già specifiche o design',
      existing: 'Esiste già qualcosa da migliorare'
    }
  },
  timing: {
    label: 'Tempi',
    options: {
      asap: 'Appena possibile',
      '1-3-months': 'Entro 1–3 mesi',
      'no-rush': 'Senza fretta'
    }
  },
  budget: {
    label: 'Budget indicativo',
    options: {
      unknown: 'Non lo so ancora',
      'up-to-2000': 'Fino a 2.000 €',
      '2000-5000': '2.000–5.000 €',
      '5000-15000': '5.000–15.000 €',
      'over-15000': 'Oltre 15.000 €'
    }
  },
  company: { label: 'Azienda' },
  topic: {
    label: 'Su cosa',
    options: {
      architecture: 'Architettura software',
      performance: 'Codice esistente e prestazioni',
      mobile: 'App mobile',
      xr: 'Realtà virtuale o aumentata',
      other: 'Altro'
    }
  },
  tech: { label: 'Tecnologie' },
  commitment: {
    label: 'Impegno',
    options: {
      project: 'A progetto',
      'part-time': 'Part-time',
      'full-time': 'Full-time'
    }
  }
};

// Own properties only: a user-supplied "constructor" must not match.
function lookup(table, key) {
  return table && Object.hasOwn(table, key) ? table[key] : undefined;
}

// ---- Text cleaning ---------------------------------------------------------

// C0/C1 controls, Unicode line separators and bidi overrides.
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g;
const CONTROLS_NOT_LF = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g;

// Controls become a space, so that words on separate lines do not merge.
export function cleanLine(value) {
  return value.toWellFormed().replace(CONTROLS, ' ').trim();
}

export function cleanMultiline(value) {
  return value.toWellFormed()
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(CONTROLS_NOT_LF, ' ')
    .trim();
}

// Largest cut point <= max (UTF-16 units) that does not split a surrogate pair.
function safeCut(text, max) {
  if (text.length <= max) return text.length;
  const last = text.charCodeAt(max - 1);
  return last >= 0xd800 && last <= 0xdbff ? max - 1 : max;
}

// Where to cut a text longer than max: after the last newline, else after the
// last space, else at the limit. Separators before min are ignored.
function cutPoint(text, max, min) {
  const newline = text.lastIndexOf('\n', max - 1) + 1;
  const space = text.lastIndexOf(' ', max - 1) + 1;
  return [newline, space].find((i) => i > min) ?? safeCut(text, max);
}

// Splits into chunks of at most max units; joined together they give the exact
// original text.
export function splitText(text, max) {
  const chunks = [];
  let rest = text;
  while (rest.length > max) {
    const cut = cutPoint(rest, max, max / 2);
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  chunks.push(rest);
  return chunks;
}

// ---- Validation ------------------------------------------------------------

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]{2,}$/;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Returns { data } or { field } (the first invalid field).
// data.details is a list of [key, value] pairs.
export function validate(input) {
  if (typeof input.type !== 'string' || !lookup(TYPES, input.type)) return { field: 'type' };

  if (typeof input.name !== 'string') return { field: 'name' };
  const name = cleanLine(input.name);
  if (!name || name.length > 100) return { field: 'name' };

  // A line break in an address is an injection attempt: reject, do not repair.
  if (typeof input.email !== 'string' || /[\r\n]/.test(input.email)) return { field: 'email' };
  const email = cleanLine(input.email);
  if (email.length > 200 || !EMAIL.test(email)) return { field: 'email' };

  const rawPhone = input.phone ?? '';
  if (typeof rawPhone !== 'string') return { field: 'phone' };
  const phone = cleanLine(rawPhone);
  if (phone.length > 40) return { field: 'phone' };

  if (typeof input.message !== 'string') return { field: 'message' };
  const message = cleanMultiline(input.message);
  if (!message || message.length > 5000) return { field: 'message' };

  const rawDetails = input.details ?? {};
  if (!isPlainObject(rawDetails)) return { field: 'details' };
  const entries = Object.entries(rawDetails);
  if (entries.length > 10) return { field: 'details' };
  const details = [];
  for (const [key, raw] of entries) {
    if (!/^[a-z_]{1,30}$/.test(key) || typeof raw !== 'string') return { field: 'details' };
    const value = cleanLine(raw);
    if (value.length > 200) return { field: 'details' };
    if (value) details.push([key, value]);
  }

  const lang = input.lang || 'it';
  if (lang !== 'it' && lang !== 'en') return { field: 'lang' };

  // Missing in pages cached before the field existed.
  const elapsed = input.elapsed ?? null;
  if (elapsed !== null && !(Number.isFinite(elapsed) && elapsed >= 0)) return { field: 'elapsed' };

  return { data: { type: input.type, name, email, phone, message, details, lang, elapsed } };
}

// ---- Outgoing messages -----------------------------------------------------

// Italian [label, value] pairs, for the notifications and the reading page.
function detailRows(details) {
  return details.map(([key, value]) => {
    const field = lookup(DETAILS, key);
    return [field?.label ?? key, lookup(field?.options, value) ?? value];
  });
}

function withMessage(data, message) {
  const lines = [
    `Nuova richiesta dal sito — ${TYPES[data.type]}`,
    '',
    `Nome: ${data.name}`,
    `E-mail: ${data.email}`
  ];
  if (data.phone) lines.push(`Telefono: ${data.phone}`);
  if (data.lang === 'en') lines.push('Lingua: inglese');
  for (const [label, value] of detailRows(data.details)) lines.push(`${label}: ${value}`);
  lines.push('', 'Messaggio:', message);
  return lines.join('\n');
}

// Whole text; link is the archive page, if there is one.
export function buildText(data, link) {
  return withMessage(data, data.message) + (link ? `\n\nArchivio: ${link}` : '');
}

// Text with at most PREVIEW_MAX units of the message, then the link to the rest.
export function buildPreviewText(data, link) {
  if (data.message.length <= PREVIEW_MAX) return buildText(data, link);
  const cut = cutPoint(data.message, PREVIEW_MAX, PREVIEW_MAX - 100);
  const preview = `${data.message.slice(0, cut).trimEnd()}…`;
  return `${withMessage(data, preview)}\n\nMessaggio completo: ${link}`;
}

// Archived: one message with preview and link (it always fits in one part).
// Not archived: the whole text, in parts to be sent in order.
function telegramTexts(data, link) {
  const text = link ? buildPreviewText(data, link) : buildText(data);
  return splitText(text, TELEGRAM_PART)
    .map((chunk, i, all) => (i === 0 ? chunk : `(${i + 1}/${all.length})\n${chunk}`));
}

export function buildBrevoPayload(data, from, to, link) {
  return {
    sender: { email: from, name: 'Sito valeriolibera.it' },
    to: [{ email: to }],
    replyTo: { email: data.email, name: data.name.slice(0, safeCut(data.name, BREVO_NAME_MAX)) },
    subject: `[${TYPES[data.type]}] ${data.name}`,
    textContent: buildText(data, link)
  };
}

// ---- Channels --------------------------------------------------------------

function telegramAccess(env) {
  const token = String(env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const chatId = String(env.TELEGRAM_CHAT_ID ?? '').trim();
  return token && chatId ? { token, chatId } : null;
}

function telegramChannel({ token, chatId }, texts) {
  return {
    name: 'telegram',
    url: `https://api.telegram.org/bot${token}/sendMessage`,
    headers: {},
    // No parse_mode: Telegram shows the text as is, user input cannot format it.
    payloads: texts.map((text) => ({
      chat_id: chatId,
      text,
      link_preview_options: { is_disabled: true }
    }))
  };
}

function configuredChannels(env, data, link) {
  const get = (key) => String(env[key] ?? '').trim();
  const channels = [];

  const telegram = telegramAccess(env);
  if (telegram) channels.push(telegramChannel(telegram, telegramTexts(data, link)));

  const apiKey = get('BREVO_API_KEY');
  const from = get('MAIL_FROM');
  const to = get('MAIL_TO');
  if (apiKey && from && to) {
    channels.push({
      name: 'brevo',
      url: 'https://api.brevo.com/v3/smtp/email',
      headers: { 'api-key': apiKey, accept: 'application/json' },
      payloads: [buildBrevoPayload(data, from, to, link)]
    });
  }
  return channels;
}

// Sends one request. Resolves to '' on success, else to a loggable reason.
async function post(channel, payload) {
  try {
    const res = await fetch(channel.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...channel.headers },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(CHANNEL_TIMEOUT_MS)
    });
    return res.ok ? '' : `HTTP ${res.status}`;
  } catch {
    // The error itself is not logged: it may contain the URL, hence the token.
    return 'no response';
  }
}

// Sends the payloads one after the other, stopping at the first failure.
// Resolves to true only if all were accepted; never rejects.
async function send(channel) {
  for (const payload of channel.payloads) {
    const failure = await post(channel, payload);
    if (failure) {
      console.error(`contact: ${channel.name} failed (${failure})`);
      return false;
    }
  }
  return true;
}

// ---- Archive (optional, D1) -------------------------------------------------

export function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Runs a database operation. Resolves to { value } or, on error or timeout, to
// null: the archive must never make a request fail. The error is not logged,
// it could contain personal data.
async function withArchive(operation, failure = 'archive failed') {
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ARCHIVE_TIMEOUT_MS);
    });
    return { value: await Promise.race([operation(), timeout]) };
  } catch {
    console.error(failure);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Stores the request as not yet notified. Resolves to its token, or null.
async function archive(db, data, ipHash, now) {
  const token = newToken();
  const row = {
    token,
    created_at: now.toISOString(),
    type: data.type,
    lang: data.lang,
    name: data.name,
    email: data.email,
    phone: data.phone,
    details: JSON.stringify(Object.fromEntries(data.details)),
    message: data.message,
    notified: 0,
    ip_hash: ipHash
  };
  const columns = Object.keys(row);
  const sql = `INSERT INTO messages (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  const done = await withArchive(async () => db.prepare(sql).bind(...Object.values(row)).run());
  return done && token;
}

function markNotified(db, token) {
  return withArchive(async () =>
    db.prepare('UPDATE messages SET notified = 1 WHERE token = ?').bind(token).run());
}

// ---- Limits ----------------------------------------------------------------

// Burst limit through a Workers Rate Limiting binding. Accepts the request if
// the binding is missing or fails.
async function withinBurst(limiter, ip) {
  if (!limiter || !ip) return true;
  try {
    return (await limiter.limit({ key: ip })).success;
  } catch {
    console.error('limit check failed');
    return true;
  }
}

function limitsFrom(env) {
  return Object.fromEntries(Object.entries(DEFAULT_LIMITS).map(([key, fallback]) => {
    const text = String(env[key] ?? '').trim();
    return [key, /^[1-9]\d{0,8}$/.test(text) ? Number(text) : fallback];
  }));
}

// The IP itself is never stored. The date in the hash makes the same visitor
// unrecognisable the day after.
export async function hashIp(ip, now, salt) {
  const text = `${ip}|${now.toISOString().slice(0, 10)}|${salt || 'valeriolibera-contact'}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const before = (now, ms) => new Date(now.getTime() - ms).toISOString();

// Which cap is already full: 'day', 'hour', 'ip' or null. Accepts the request
// if the count fails. Reads only index ranges, at most a few dozen rows.
async function reachedCap(db, limits, ipHash, now) {
  const counted = await withArchive(async () => db.prepare(
    'SELECT COUNT(*) AS day, TOTAL(created_at > ?) AS hour,' +
    ' (SELECT COUNT(*) FROM messages WHERE ip_hash = ?) AS ip' +
    ' FROM messages WHERE created_at > ?'
  ).bind(before(now, HOUR_MS), ipHash, before(now, DAY_MS)).first(), 'limit check failed');
  if (!counted) return null;
  const { day, hour, ip } = counted.value;
  if (day >= limits.LIMIT_DAY) return 'day';
  if (hour >= limits.LIMIT_HOUR) return 'hour';
  if (ip >= limits.LIMIT_IP_DAY) return 'ip';
  return null;
}

// Tells the owner that a global cap is full, at most once per UTC day.
async function alertOwner(env, cap, limits, now) {
  const telegram = telegramAccess(env);
  if (!telegram) return;
  const [max, windowMs, period] = cap === 'day'
    ? [limits.LIMIT_DAY, DAY_MS, 'in 24 ore']
    : [limits.LIMIT_HOUR, HOUR_MS, "in un'ora"];

  const claimed = await withArchive(async () => {
    const { meta } = await env.DB.prepare('INSERT OR IGNORE INTO limit_alerts (day, created_at) VALUES (?, ?)')
      .bind(now.toISOString().slice(0, 10), now.toISOString()).run();
    if (!(meta.changes > 0)) return null;
    // A place becomes free when the max-th newest message leaves the window.
    return env.DB.prepare('SELECT created_at FROM messages ORDER BY created_at DESC LIMIT 1 OFFSET ?')
      .bind(max - 1).first();
  }, 'limit alert failed');
  if (!claimed?.value) return;

  const until = new Date(Date.parse(claimed.value.created_at) + windowMs).toLocaleString('it-IT', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Rome'
  });
  await send(telegramChannel(telegram, [
    `Limite di messaggi raggiunto sul modulo contatti: ${max} ${period}, ` +
    `le richieste oltre il limite vengono rifiutate fino a: ${until}. ` +
    'Per oggi non riceverai altri avvisi come questo.'
  ]));
}

// ---- Reading page ----------------------------------------------------------

export function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value).replace(/[&<>"']/g, (c) => entities[c]);
}

function emailHtml(email) {
  if (!EMAIL.test(email)) return escapeHtml(email);
  // Encoded, so that "?" in the address cannot add headers to the mailto.
  const href = `mailto:${encodeURIComponent(email).replace('%40', '@')}`;
  return `<a href="${escapeHtml(href)}">${escapeHtml(email)}</a>`;
}

export function buildPage(row) {
  const type = lookup(TYPES, row.type) ?? row.type;
  const date = new Date(row.created_at).toLocaleString('it-IT', {
    dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Rome'
  });
  const rows = [
    ['Data', escapeHtml(date)],
    ['Nome', escapeHtml(row.name)],
    ['E-mail', emailHtml(row.email)]
  ];
  if (row.phone) rows.push(['Telefono', escapeHtml(row.phone)]);
  if (row.lang === 'en') rows.push(['Lingua', 'inglese']);
  for (const [label, value] of detailRows(Object.entries(JSON.parse(row.details)))) {
    rows.push([escapeHtml(label), escapeHtml(value)]);
  }
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Richiesta dal sito — ${escapeHtml(type)}</title>
<style>
:root { color-scheme: light dark; --bg: #fff; --fg: #111; --muted: #666; --line: #ccc; }
@media (prefers-color-scheme: dark) { :root { --bg: #111; --fg: #eee; --muted: #999; --line: #444; } }
body { margin: 0 auto; max-width: 42rem; padding: 1.5rem 1rem; background: var(--bg); color: var(--fg);
  font: 1rem/1.6 ui-monospace, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
h1 { font-size: 1.2rem; }
dt { color: var(--muted); font-size: .85rem; }
dd { margin: 0 0 .75rem; }
a { color: inherit; }
.message { border-top: 1px solid var(--line); padding-top: 1rem; white-space: pre-wrap; }
</style>
</head>
<body>
<h1>${escapeHtml(type)}</h1>
<dl>
${rows.map(([label, html]) => `<dt>${label}</dt><dd>${html}</dd>`).join('\n')}
</dl>
<div class="message">${escapeHtml(row.message)}</div>
</body>
</html>
`;
}

const PAGE_HEADERS = {
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff'
};

function plain(status, text, extra) {
  return new Response(text, {
    status,
    headers: { ...PAGE_HEADERS, 'content-type': 'text/plain; charset=utf-8', ...extra }
  });
}

const notFound = () => plain(404, 'Not found\n');

// GET /api/contact/m/<token>. No CORS headers: it is not meant for scripts.
async function readMessage(request, env, token) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return plain(405, 'Method not allowed\n', { allow: 'GET, HEAD' });
  }
  if (!await withinBurst(env.READ_LIMIT, clientIp(request))) {
    return plain(429, 'Too many requests\n', { 'retry-after': '60' });
  }
  if (!env.DB || !/^[0-9a-f]{32}$/.test(token)) return notFound();

  const found = await withArchive(async () =>
    env.DB.prepare('SELECT * FROM messages WHERE token = ?').bind(token).first());
  // Not a 404: the message may well exist. Says nothing about the token.
  if (!found) return plain(503, 'Archivio non disponibile, riprova.\n');
  if (!found.value) return notFound();

  return new Response(buildPage(found.value), {
    headers: { ...PAGE_HEADERS, 'content-type': 'text/html; charset=utf-8' }
  });
}

// ---- HTTP ------------------------------------------------------------------

// Set by Cloudflare on every request; missing only in local tests.
function clientIp(request) {
  return request.headers.get('cf-connecting-ip') ?? '';
}

export function isAllowedOrigin(origin, env) {
  const extra = String(env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return SITE_ORIGINS.includes(origin) || extra.includes(origin);
}

// Returns the body text, or null as soon as it exceeds max bytes.
async function readBody(request, max) {
  if (Number(request.headers.get('content-length')) > max) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith(READ_PREFIX)) {
      return readMessage(request, env, pathname.slice(READ_PREFIX.length));
    }
    if (pathname !== FORM_PATH) return notFound();

    const origin = request.headers.get('origin');
    const allowed = origin !== null && isAllowedOrigin(origin, env);

    const headers = { 'cache-control': 'no-store', vary: 'Origin' };
    if (allowed) headers['access-control-allow-origin'] = origin;
    const json = (status, body, extra) =>
      Response.json(body, { status, headers: { ...headers, ...extra } });
    const fail = (status, error, extra) => json(status, { ok: false, error }, extra);

    if (origin !== null && !allowed) return fail(403, 'forbidden_origin');

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...headers,
          'access-control-allow-methods': 'POST, OPTIONS',
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '86400'
        }
      });
    }
    if (request.method !== 'POST') {
      return fail(405, 'method_not_allowed', { allow: 'POST, OPTIONS' });
    }

    const mediaType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (mediaType !== 'application/json') return fail(415, 'unsupported_media_type');

    const body = await readBody(request, MAX_BODY_BYTES);
    if (body === null) return fail(413, 'too_large');

    const ip = clientIp(request);
    if (!await withinBurst(env.RATE_LIMIT, ip)) {
      return fail(429, 'rate_limited', { 'retry-after': '60' });
    }

    let input;
    try {
      input = JSON.parse(body);
    } catch {
      return fail(400, 'invalid_json');
    }
    if (!isPlainObject(input)) return fail(400, 'invalid_json');

    // Honeypot filled in: a bot. Pretend everything went well.
    if (typeof input.hp === 'string' && input.hp !== '') return json(200, { ok: true });

    const { data, field } = validate(input);
    if (field) return json(400, { ok: false, error: 'invalid', field });

    // Sent too quickly for a person: same treatment as the honeypot.
    if (data.elapsed !== null && data.elapsed < MIN_ELAPSED_MS) return json(200, { ok: true });

    let token = null;
    if (env.DB) {
      const now = new Date();
      const limits = limitsFrom(env);
      const ipHash = ip ? await hashIp(ip, now, env.IP_HASH_SALT) : null;
      const cap = await reachedCap(env.DB, limits, ipHash, now);
      if (cap) {
        // In the background: the alert never delays or fails the response.
        if (cap !== 'ip') {
          const alert = alertOwner(env, cap, limits, now);
          ctx?.waitUntil?.(alert);
        }
        return fail(429, 'rate_limited');
      }
      // Archived first: if the notifications fail, the request is not lost.
      token = await archive(env.DB, data, ipHash, now);
    }
    const base = String(env.PUBLIC_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
    const link = token && `${base}${READ_PREFIX}${token}`;

    const channels = configuredChannels(env, data, link);
    if (channels.length === 0) {
      console.error('contact: no channel configured');
      return fail(500, 'not_configured');
    }

    const results = await Promise.all(channels.map(send));
    if (!results.includes(true)) return fail(502, 'delivery_failed');
    if (token) await markNotified(env.DB, token);
    return json(200, { ok: true });
  }
};
