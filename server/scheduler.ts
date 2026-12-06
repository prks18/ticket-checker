import { config } from './config.ts';
import { addLog, getRule, listRules, recordCheck, setNextCheck, setResolvedMovie, setStatus } from './db.ts';
import { broadcast } from './events.ts';
import { fetchSessions, HttpError, resolveMovie, type MovieCandidate } from './district.ts';
import { filterSessions } from './matcher.ts';
import { buildAlertText, ntfyContent, sendExternal } from './notify.ts';
import type { Rule, Session } from './types.ts';

type Watchable = Pick<Rule, 'city' | 'movieQuery' | 'movieId' | 'movieSlug' | 'movieTitle' | 'dates' | 'theatres' | 'theatreIds' | 'formats' | 'screens' | 'timeFrom' | 'timeTo'>;

export interface Evaluation {
  movie: MovieCandidate | null;
  candidates: MovieCandidate[];
  perDate: { date: string; parsed: number; matched: number; pageUrl: string }[];
  sessions: Session[]; // every bookable-or-not session parsed across dates
  matches: Session[];
  notes: string[];
}

const timers = new Map<number, NodeJS.Timeout>();
const running = new Set<number>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function log(ruleId: number | null, level: 'info' | 'warn' | 'error' | 'match', message: string) {
  broadcast('log', addLog(ruleId, level, message));
}

export function broadcastRules() {
  broadcast('rules', listRules());
}

/**
 * Core check, shared by the scheduler and "Test Scraper Now".
 * Read-only: it does not touch the database.
 */
export async function evaluate(rule: Watchable): Promise<Evaluation> {
  const notes: string[] = [];
  let movie: MovieCandidate | null = null;
  let candidates: MovieCandidate[] = [];
  if (rule.movieId && rule.movieSlug) {
    movie = { id: rule.movieId, slug: rule.movieSlug, title: rule.movieTitle ?? rule.movieSlug };
  } else {
    const r = await resolveMovie(rule.movieQuery);
    movie = r.best;
    candidates = r.candidates;
    if (!movie) notes.push(`No District movie matches "${rule.movieQuery}" yet`);
  }
  const perDate: Evaluation['perDate'] = [];
  const sessions: Session[] = [];
  if (movie) {
    for (let i = 0; i < rule.dates.length; i++) {
      const date = rule.dates[i];
      if (i > 0) await sleep(config.requestGapMs);
      const { sessions: parsed, pageUrl } = await fetchSessions(movie, rule.city, date);
      const matched = filterSessions(parsed, { ...rule, dates: [date] }).length;
      perDate.push({ date, parsed: parsed.length, matched, pageUrl });
      sessions.push(...parsed);
      if (!parsed.length) notes.push(`${date}: no shows listed yet`);
    }
  }
  const matches = movie ? filterSessions(sessions, rule) : [];
  return { movie, candidates, perDate, sessions, matches, notes };
}

export function scheduleNext(ruleId: number, delayMs?: number) {
  clearTimeout(timers.get(ruleId));
  timers.delete(ruleId);
  const rule = getRule(ruleId);
  if (!rule || rule.status !== 'Watching') {
    setNextCheck(ruleId, null);
    return;
  }
  // ±20% jitter so checks don't line up into a fixed pattern.
  const base = delayMs ?? rule.intervalMin * 60_000;
  const delay = delayMs ?? Math.round(base * (0.8 + Math.random() * 0.4));
  setNextCheck(ruleId, new Date(Date.now() + delay).toISOString());
  timers.set(
    ruleId,
    setTimeout(() => void runCheck(ruleId), delay),
  );
  broadcastRules();
}

export function cancel(ruleId: number) {
  clearTimeout(timers.get(ruleId));
  timers.delete(ruleId);
}

export async function runCheck(ruleId: number): Promise<void> {
  timers.delete(ruleId);
  const rule = getRule(ruleId);
  if (!rule || rule.status !== 'Watching') return;
  if (running.has(ruleId)) return;
  running.add(ruleId);
  let retryDelay: number | undefined;
  try {
    const ev = await evaluate(rule);
    const latest = getRule(ruleId);
    if (!latest || latest.status !== 'Watching') return; // paused/deleted while we were fetching

    if (ev.movie && (ev.movie.id !== rule.movieId || ev.movie.slug !== rule.movieSlug)) {
      setResolvedMovie(ruleId, ev.movie);
      log(ruleId, 'info', `Resolved "${rule.movieQuery}" to ${ev.movie.title} (MV${ev.movie.id})`);
    }
    for (const d of ev.perDate) {
      log(ruleId, 'info', `${rule.city} ${d.date}: ${d.parsed} shows parsed, ${d.matched} match filters`);
    }
    for (const n of ev.notes) log(ruleId, 'warn', n);

    const now = new Date().toISOString();
    if (ev.matches.length) {
      setStatus(ruleId, 'Triggered');
      recordCheck(ruleId, {
        lastChecked: now,
        nextCheck: null,
        lastResult: `Triggered: ${ev.matches.length} matching show(s)`,
        matches: ev.matches,
      });
      log(ruleId, 'match', `MATCH: ${ev.matches.length} show(s) for ${ev.movie?.title}`);
      broadcastRules();
      broadcast('alert', { ruleId, matches: ev.matches });
      const alertRule = { ...rule, movieTitle: ev.movie?.title ?? rule.movieTitle };
      const results = await sendExternal(buildAlertText(alertRule, ev.matches), ntfyContent(alertRule, ev.matches));
      for (const r of results) {
        if (r.error === 'not configured') continue;
        log(ruleId, r.ok ? 'info' : 'error', r.ok ? `Sent ${r.channel} alert` : `${r.channel} alert failed: ${r.error}`);
      }
      return;
    }

    const summary = ev.movie
      ? `Watching: ${ev.perDate.reduce((n, d) => n + d.parsed, 0)} show(s) listed, none match`
      : 'Watching: movie not found on District yet';
    recordCheck(ruleId, { lastChecked: now, nextCheck: null, lastResult: summary });
    scheduleNext(ruleId);
  } catch (e) {
    const msg = (e as Error).message;
    const rateLimited = e instanceof HttpError && (e.status === 429 || e.status >= 500);
    retryDelay = rateLimited ? 5 * 60_000 : undefined;
    log(ruleId, 'error', `Check failed: ${msg}${retryDelay ? ' (backing off 5 min)' : ''}`);
    recordCheck(ruleId, { lastChecked: new Date().toISOString(), nextCheck: null, lastResult: `Error: ${msg}` });
    if (getRule(ruleId)?.status === 'Watching') scheduleNext(ruleId, retryDelay);
  } finally {
    running.delete(ruleId);
    broadcastRules();
  }
}

/** Start watching every rule that was Watching when the server last stopped. */
export function startAll() {
  for (const r of listRules()) {
    if (r.status === 'Watching') scheduleNext(r.id, 2_000 + Math.round(Math.random() * 8_000));
  }
}
