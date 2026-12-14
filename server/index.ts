import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { channelsConfigured, config, effectiveDiscordWebhook, effectiveNtfyTopic, runtime } from './config.ts';
import {
  addLog,
  deleteRule,
  getRule,
  insertRule,
  listRules,
  recentLogs,
  setResolvedMovie,
  setStatus,
  updateRuleFields,
  type RuleWrite,
} from './db.ts';
import { addClient, broadcast } from './events.ts';
import { cityLabel, fetchCatalog, fetchFormatOptions, listCities, listMovies, resolveMovie } from './district.ts';
import { clearFailures, describeBasicAuth, isLockedOut, recordFailure } from './auth.ts';
import { normaliseRuleInput, ValidationError } from './matcher.ts';
import { buildAlertText, ntfyContent, sendDiscord, sendNtfy, sendTelegram } from './notify.ts';
import { cancel, broadcastRules, evaluate, scheduleNext, startAll } from './scheduler.ts';
import type { RuleInput } from './types.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = join(ROOT, 'web', 'dist');

class BadRequest extends ValidationError {}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readJson<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new BadRequest('Body must be JSON');
  }
}

type Resolved = { id: string; slug: string; title: string };

/** Movie picked from the dropdown wins; otherwise fall back to fuzzy lookup by name. */
async function pickMovie(n: ReturnType<typeof normaliseRuleInput>): Promise<Resolved | null> {
  if (n.movieId && n.movieSlug) return { id: n.movieId, slug: n.movieSlug, title: n.movieTitle ?? n.movieQuery };
  const r = await resolveMovie(n.movieQuery);
  return r.best ? { id: r.best.id, slug: r.best.slug, title: r.best.title } : null;
}

function toWrite(n: ReturnType<typeof normaliseRuleInput>, resolved: Resolved | null): RuleWrite {
  return {
    name: n.name,
    city: n.city,
    movieQuery: n.movieQuery,
    movieId: resolved?.id ?? null,
    movieSlug: resolved?.slug ?? null,
    movieTitle: resolved?.title ?? null,
    dates: n.dates,
    theatres: n.theatres,
    theatreIds: n.theatreIds,
    formats: n.formats,
    screens: n.screens,
    timeFrom: n.timeFrom,
    timeTo: n.timeTo,
    intervalMin: n.intervalMin,
  };
}

const sample = <T>(xs: T[], n: number) => xs.slice(0, n);

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;
  const method = req.method ?? 'GET';

  if (method === 'GET' && path === '/api/events') return addClient(res);

  if (method === 'GET' && path === '/api/rules') return json(res, 200, listRules());

  if (method === 'GET' && path === '/api/logs') return json(res, 200, recentLogs());

  if (method === 'GET' && path === '/api/config') return json(res, 200, { channels: channelsConfigured(), cities: ['bengaluru', 'chennai', 'delhi-ncr', 'hyderabad', 'mumbai', 'jaipur', 'pune', 'lucknow', 'vizag', 'guntur', 'trivandrum', 'kochi'] });

  if (method === 'GET' && path === '/api/settings') {
    // Values shown in the dashboard. The webhook is masked so it isn't sitting around in full form.
    const webhook = effectiveDiscordWebhook();
    return json(res, 200, {
      ntfyTopic: effectiveNtfyTopic(),
      discordWebhookSet: Boolean(webhook),
      discordWebhookTail: webhook ? `…${webhook.slice(-8)}` : '',
      channels: channelsConfigured(),
    });
  }

  if (method === 'PUT' && path === '/api/settings') {
    // Runtime overrides for settings that don't have their own form field elsewhere.
    // Stored in memory for this process; env vars remain the baseline after a restart
    // unless an override has been set again (see config.ts).
    const body = await readJson<{ ntfyTopic?: string; discordWebhook?: string }>(req);
    if ('ntfyTopic' in body) runtime.ntfyTopic = (body.ntfyTopic ?? '').trim();
    if ('discordWebhook' in body) runtime.discordWebhook = (body.discordWebhook ?? '').trim().replace(/\/+$/, '');
    return json(res, 200, { channels: channelsConfigured() });
  }

  if (method === 'GET' && path === '/api/cities') return json(res, 200, await listCities());

  if (method === 'GET' && path === '/api/catalog') {
    // Dropdown data for a city: every cinema, the movies now showing there, and other District titles.
    const city = (url.searchParams.get('city') ?? '').trim().toLowerCase();
    if (!city) throw new ValidationError('city is required');
    const { cinemas, movies } = await fetchCatalog(city);
    const inCity = new Set(movies.map((m) => m.id));
    const more = (await listMovies().catch(() => [])).filter((m) => !inCity.has(m.id));
    return json(res, 200, { city, label: cityLabel(city), cinemas, movies, more });
  }

  if (method === 'GET' && path === '/api/formats') {
    // Formats and screens seen on this movie's shows (plus a baseline list before shows exist).
    const city = (url.searchParams.get('city') ?? '').trim().toLowerCase();
    const id = url.searchParams.get('movieId') ?? '';
    const slug = url.searchParams.get('slug') ?? '';
    const dates = (url.searchParams.get('dates') ?? '').split(',').filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
    if (!city || !id || !slug) throw new ValidationError('city, movieId and slug are required');
    return json(res, 200, await fetchFormatOptions({ id, slug }, city, dates));
  }

  if (method === 'GET' && path === '/api/movies') {
    const q = url.searchParams.get('q') ?? '';
    const r = await resolveMovie(q);
    return json(res, 200, { best: r.best, candidates: r.candidates, total: (await listMovies()).length });
  }

  if (method === 'POST' && path === '/api/test-scrape') {
    // Dry run from the form, nothing is saved.
    const input = await readJson<RuleInput>(req);
    const n = normaliseRuleInput(input);
    const ev = await evaluate(n);
    return json(res, 200, {
      movie: ev.movie,
      candidates: ev.candidates,
      perDate: ev.perDate,
      notes: ev.notes,
      matchCount: ev.matches.length,
      matches: ev.matches,
      sampleSessions: sample(ev.sessions, 40),
    });
  }

  if (method === 'POST' && path === '/api/rules') {
    const input = await readJson<RuleInput>(req);
    const n = normaliseRuleInput(input);
    const resolved = await pickMovie(n);
    const id = insertRule(toWrite(n, resolved));
    if (!resolved) {
      broadcast('log', addLog(id, 'warn', `"${n.movieQuery}" not found on District yet; will keep checking`));
    }
    scheduleNext(id, 2_000);
    broadcastRules();
    return json(res, 201, getRule(id));
  }

  const m = path.match(/^\/api\/rules\/(\d+)(?:\/(\w+))?$/);
  if (m) {
    const id = Number(m[1]);
    const action = m[2];
    const rule = getRule(id);
    if (!rule) return json(res, 404, { error: 'Rule not found' });

    if (method === 'PUT' && !action) {
      const input = await readJson<RuleInput>(req);
      const n = normaliseRuleInput(input);
      const sameMovie = !n.movieId && n.movieQuery === rule.movieQuery && rule.movieId && rule.movieSlug;
      const resolved = sameMovie ? { id: rule.movieId!, slug: rule.movieSlug!, title: rule.movieTitle ?? rule.movieQuery } : await pickMovie(n);
      cancel(id);
      updateRuleFields(id, toWrite(n, resolved));
      scheduleNext(id, 2_000);
      broadcastRules();
      return json(res, 200, getRule(id));
    }

    if (method === 'DELETE' && !action) {
      cancel(id);
      deleteRule(id);
      broadcastRules();
      return json(res, 200, { ok: true });
    }

    if (method === 'POST' && action === 'pause') {
      cancel(id);
      setStatus(id, 'Paused');
      scheduleNext(id);
      broadcastRules();
      return json(res, 200, getRule(id));
    }

    if (method === 'POST' && (action === 'resume' || action === 'rearm')) {
      setStatus(id, 'Watching');
      scheduleNext(id, 1_000);
      broadcastRules();
      return json(res, 200, getRule(id));
    }

    if (method === 'POST' && action === 'test') {
      // Dry run for a saved rule: fetches and filters, changes no state.
      const ev = await evaluate(rule);
      return json(res, 200, {
        movie: ev.movie,
        perDate: ev.perDate,
        notes: ev.notes,
        matchCount: ev.matches.length,
        matches: ev.matches,
        sampleSessions: sample(ev.sessions, 40),
      });
    }

    if (method === 'POST' && action === 'resolve') {
      // Persist the movie a rule resolved to, e.g. after the user picks a candidate.
      const { movieId, movieSlug, movieTitle } = await readJson<{ movieId: string; movieSlug: string; movieTitle: string }>(req);
      setResolvedMovie(id, { id: movieId, slug: movieSlug, title: movieTitle });
      broadcastRules();
      return json(res, 200, getRule(id));
    }
  }

  if (method === 'POST' && path === '/api/test-alert') {
    // Send a real notification through one or every configured channel.
    const body = await readJson<{ ruleId?: number; channel?: string }>(req);
    const rule = body.ruleId ? getRule(body.ruleId) : null;
    const text = rule
      ? buildAlertText(rule, rule.matches.length ? rule.matches : [])
      : '🧪 District Watcher test alert: your notification setup works.';
    const ntfy = rule && rule.matches.length ? ntfyContent(rule, rule.matches) : undefined;
    let results;
    if (body.channel === 'ntfy') results = [await sendNtfy(text, ntfy)];
    else if (body.channel === 'discord') results = [await sendDiscord(text)];
    else if (body.channel === 'telegram') results = [await sendTelegram(text)];
    else {
      results = await Promise.all([sendTelegram(text), sendDiscord(text), sendNtfy(text, ntfy)]);
    }
    return json(res, 200, { results });
  }

  if (method === 'GET' && path.startsWith('/api/')) return json(res, 404, { error: 'Not found' });
  return json(res, 404, { error: 'Not found' });
}

function serveStatic(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  let file = normalize(join(DIST, decodeURIComponent(url.pathname)));
  if (!file.startsWith(DIST) || !existsSync(file) || url.pathname === '/') file = join(DIST, 'index.html');
  if (!existsSync(file)) {
    res.writeHead(503, { 'Content-Type': 'text/plain' });
    return res.end('Web UI not built. Run: npm run build');
  }
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
  };
  res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
}

const AUTH_ON = Boolean(config.auth.password);
const isLocal = ['127.0.0.1', 'localhost', '::1'].includes(config.host);

// A server reachable from other machines must not be open to everyone.
if (!AUTH_ON && !isLocal && process.env.ALLOW_NO_AUTH !== '1') {
  console.error(`Refusing to listen on ${config.host} without a password. Set DASHBOARD_PASSWORD (or ALLOW_NO_AUTH=1 to override).`);
  process.exit(1);
}

/** The caller's address, honouring the proxy header that hosting platforms add. */
function clientIp(req: IncomingMessage): string {
  const fwd = (req.headers['fly-client-ip'] ?? req.headers['x-forwarded-for']) as string | undefined;
  return fwd?.split(',')[0].trim() || req.socket.remoteAddress || 'unknown';
}

/** Returns true when the request may proceed; otherwise it has already been answered. */
function authorise(req: IncomingMessage, res: ServerResponse): boolean {
  if (!AUTH_ON) return true;
  const path = (req.url ?? '/').split('?')[0];
  if (path === '/api/health') return true; // platform health checks carry no password
  const ip = clientIp(req);
  if (isLockedOut(ip)) {
    console.log(`auth: ${ip} is locked out after too many failed attempts`);
    res.writeHead(429, { 'Content-Type': 'text/plain', 'Retry-After': '600' });
    res.end('Too many failed attempts. Try again later.');
    return false;
  }
  const result = describeBasicAuth(req.headers.authorization, config.auth.user, config.auth.password);
  if (result === 'ok') {
    clearFailures(ip);
    return true;
  }
  // No header at all is just the browser's first visit; only wrong credentials count against the limit.
  if (result !== 'no-credentials') {
    recordFailure(ip);
    console.log(`auth: login failed from ${ip}: ${result}`); // reason only, never the password
  }
  res.writeHead(401, { 'Content-Type': 'text/plain', 'WWW-Authenticate': 'Basic realm="Ticket Checker", charset="UTF-8"' });
  res.end('Password required');
  return false;
}

const server = createServer((req, res) => {
  if ((req.url ?? '').split('?')[0] === '/api/health') return json(res, 200, { ok: true });
  if (!authorise(req, res)) return;
  const handler = req.url?.startsWith('/api/') ? route(req, res) : Promise.resolve(serveStatic(req, res));
  handler.catch((e: unknown) => {
    // Validation/bad input -> 400; anything else (e.g. District unreachable) -> 502.
    const status = e instanceof ValidationError ? 400 : 502;
    const message = e instanceof Error ? e.message : String(e);
    if (!res.headersSent) json(res, status, { error: message });
    else res.end();
  });
});

server.listen(config.port, config.host, () => {
  console.log(`Ticket Checker running at http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}${AUTH_ON ? ' (password protected)' : ''}`);
  startAll();
});
