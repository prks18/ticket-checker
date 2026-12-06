import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';
import type { LogEntry, Rule, ScreenPick, Session, Status } from './types.ts';

mkdirSync(dirname(config.dbPath), { recursive: true });
export const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec(`
CREATE TABLE IF NOT EXISTS rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL,
  movie_query TEXT NOT NULL,
  movie_id TEXT, movie_slug TEXT, movie_title TEXT,
  dates TEXT NOT NULL,
  theatres TEXT NOT NULL DEFAULT '[]',
  formats TEXT NOT NULL DEFAULT '[]',
  time_from TEXT, time_to TEXT,
  interval_min INTEGER NOT NULL DEFAULT 2,
  status TEXT NOT NULL DEFAULT 'Watching',
  last_checked TEXT, next_check TEXT, last_result TEXT,
  matches TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  rule_id INTEGER,
  level TEXT NOT NULL,
  message TEXT NOT NULL
);
`);

// Columns added after the first release: add them to databases created before.
const existing = (db.prepare('PRAGMA table_info(rules)').all() as { name: string }[]).map((c) => c.name);
for (const [col, ddl] of [
  ['theatre_ids', "TEXT NOT NULL DEFAULT '[]'"],
  ['screens', "TEXT NOT NULL DEFAULT '[]'"],
] as const) {
  if (!existing.includes(col)) db.exec(`ALTER TABLE rules ADD COLUMN ${col} ${ddl}`);
}

type RuleRow = Record<string, string | number | null>;

function fromRow(r: RuleRow): Rule {
  return {
    id: Number(r.id),
    name: String(r.name),
    city: String(r.city),
    movieQuery: String(r.movie_query),
    movieId: (r.movie_id as string) ?? null,
    movieSlug: (r.movie_slug as string) ?? null,
    movieTitle: (r.movie_title as string) ?? null,
    dates: JSON.parse(String(r.dates)),
    theatres: JSON.parse(String(r.theatres)),
    theatreIds: JSON.parse(String(r.theatre_ids ?? '[]')),
    formats: JSON.parse(String(r.formats)),
    screens: JSON.parse(String(r.screens ?? '[]')) as ScreenPick[],
    timeFrom: (r.time_from as string) ?? null,
    timeTo: (r.time_to as string) ?? null,
    intervalMin: Number(r.interval_min),
    status: r.status as Status,
    lastChecked: (r.last_checked as string) ?? null,
    nextCheck: (r.next_check as string) ?? null,
    lastResult: (r.last_result as string) ?? null,
    matches: JSON.parse(String(r.matches)) as Session[],
    createdAt: String(r.created_at),
  };
}

export function listRules(): Rule[] {
  return (db.prepare('SELECT * FROM rules ORDER BY id').all() as RuleRow[]).map(fromRow);
}

export function getRule(id: number): Rule | null {
  const row = db.prepare('SELECT * FROM rules WHERE id = ?').get(id) as RuleRow | undefined;
  return row ? fromRow(row) : null;
}

export interface RuleWrite {
  name: string;
  city: string;
  movieQuery: string;
  movieId: string | null;
  movieSlug: string | null;
  movieTitle: string | null;
  dates: string[];
  theatres: string[];
  theatreIds: string[];
  formats: string[];
  screens: ScreenPick[];
  timeFrom: string | null;
  timeTo: string | null;
  intervalMin: number;
}

export function insertRule(w: RuleWrite): number {
  const res = db
    .prepare(
      `INSERT INTO rules (name, city, movie_query, movie_id, movie_slug, movie_title, dates, theatres, theatre_ids,
         formats, screens, time_from, time_to, interval_min, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      w.name, w.city, w.movieQuery, w.movieId, w.movieSlug, w.movieTitle,
      JSON.stringify(w.dates), JSON.stringify(w.theatres), JSON.stringify(w.theatreIds),
      JSON.stringify(w.formats), JSON.stringify(w.screens),
      w.timeFrom, w.timeTo, w.intervalMin, new Date().toISOString(),
    );
  return Number(res.lastInsertRowid);
}

export function updateRuleFields(id: number, w: RuleWrite) {
  db.prepare(
    `UPDATE rules SET name=?, city=?, movie_query=?, movie_id=?, movie_slug=?, movie_title=?, dates=?, theatres=?,
       theatre_ids=?, formats=?, screens=?, time_from=?, time_to=?, interval_min=?, status='Watching', matches='[]' WHERE id=?`,
  ).run(
    w.name, w.city, w.movieQuery, w.movieId, w.movieSlug, w.movieTitle,
    JSON.stringify(w.dates), JSON.stringify(w.theatres), JSON.stringify(w.theatreIds),
    JSON.stringify(w.formats), JSON.stringify(w.screens),
    w.timeFrom, w.timeTo, w.intervalMin, id,
  );
}

export function setStatus(id: number, status: Status) {
  db.prepare('UPDATE rules SET status = ? WHERE id = ?').run(status, id);
}

export function setResolvedMovie(id: number, m: { id: string; slug: string; title: string }) {
  db.prepare('UPDATE rules SET movie_id=?, movie_slug=?, movie_title=? WHERE id=?').run(m.id, m.slug, m.title, id);
}

export function recordCheck(id: number, fields: { lastChecked: string; nextCheck: string | null; lastResult: string; matches?: Session[] }) {
  if (fields.matches) {
    db.prepare('UPDATE rules SET last_checked=?, next_check=?, last_result=?, matches=? WHERE id=?').run(
      fields.lastChecked, fields.nextCheck, fields.lastResult, JSON.stringify(fields.matches), id,
    );
  } else {
    db.prepare('UPDATE rules SET last_checked=?, next_check=?, last_result=? WHERE id=?').run(
      fields.lastChecked, fields.nextCheck, fields.lastResult, id,
    );
  }
}

export function setNextCheck(id: number, nextCheck: string | null) {
  db.prepare('UPDATE rules SET next_check = ? WHERE id = ?').run(nextCheck, id);
}

export function deleteRule(id: number) {
  db.prepare('DELETE FROM rules WHERE id = ?').run(id);
}

export function addLog(ruleId: number | null, level: LogEntry['level'], message: string): LogEntry {
  const ts = new Date().toISOString();
  const res = db.prepare('INSERT INTO logs (ts, rule_id, level, message) VALUES (?, ?, ?, ?)').run(ts, ruleId, level, message);
  return { id: Number(res.lastInsertRowid), ts, ruleId, level, message };
}

export function recentLogs(limit = 300): LogEntry[] {
  const rows = db.prepare('SELECT * FROM logs ORDER BY id DESC LIMIT ?').all(limit) as RuleRow[];
  return rows
    .reverse()
    .map((r) => ({ id: Number(r.id), ts: String(r.ts), ruleId: r.rule_id === null ? null : Number(r.rule_id), level: r.level as LogEntry['level'], message: String(r.message) }));
}
