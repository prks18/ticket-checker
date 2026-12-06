import type { Rule, RuleInput, ScreenPick, Session } from './types.ts';
import { norm } from './district.ts';

export class ValidationError extends Error {}

export const TIME_PRESETS: Record<string, [string, string]> = {
  Morning: ['00:00', '11:59'],
  Afternoon: ['12:00', '15:59'],
  Evening: ['16:00', '19:59'],
  Night: ['20:00', '23:59'],
};

export function toMinutes(hhmm: string): number {
  const m = hhmm.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) throw new Error(`Invalid time "${hhmm}" (use HH:MM)`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** District screens look like "AUDI 03"; accept "Audi 3", "audi3", "Audi 03". */
function normScreen(s: string): string {
  return norm(s).replace(/^([a-z]+)0+(\d)/, '$1$2');
}

const DIMENSION_ONLY = new Set(['2d', '3d']);

/**
 * A format pick matches when it equals one of the show's features ("IMAX", "4DX", "2D"),
 * so choosing "2D" means plain 2D rather than "IMAX 2D". Free-typed text such as
 * "Dolby Atmos" also matches anywhere in the show's format, screen name or tags.
 */
export function matchesFormat(session: Session, filters: string[]): boolean {
  if (!filters.length) return true;
  const features = (session.features ?? []).map(norm);
  const haystack = [session.format, session.screen, ...session.tags].map((h) => ({ raw: norm(h), screen: normScreen(h) }));
  return filters.some((f) => {
    const nf = norm(f);
    if (!nf) return false;
    if (features.includes(nf)) return true;
    if (DIMENSION_ONLY.has(nf)) return false;
    const sf = normScreen(f);
    return haystack.some((h) => h.raw.includes(nf) || (sf && h.screen.includes(sf)));
  });
}

/** A specific screen at a specific cinema (picked from the dropdown). */
export function matchesScreens(session: Session, picks: ScreenPick[]): boolean {
  return picks.some((p) => p.cinemaId === session.cinemaId && normScreen(p.screen) === normScreen(session.screen));
}

/** Format picks and screen picks are alternatives: any one of them is enough. */
export function matchesFormatOrScreen(session: Session, formats: string[], screens: ScreenPick[]): boolean {
  if (!formats.length && !screens.length) return true;
  return (formats.length > 0 && matchesFormat(session, formats)) || (screens.length > 0 && matchesScreens(session, screens));
}

/** Picked cinemas match by District id; typed names fall back to a substring match. */
export function matchesTheatre(session: Session, theatres: string[], theatreIds: string[] = []): boolean {
  if (theatreIds.length) return theatreIds.includes(session.cinemaId);
  if (!theatres.length) return true;
  const name = norm(session.cinema);
  return theatres.some((f) => {
    const nf = norm(f);
    return nf.length > 0 && name.includes(nf);
  });
}

export function matchesTime(session: Session, from: string | null, to: string | null): boolean {
  if (!from || !to) return true;
  const t = toMinutes(session.time);
  return t >= toMinutes(from) && t <= toMinutes(to);
}

/** A session matches when it is bookable and satisfies every filter on the rule. */
export function filterSessions(
  sessions: Session[],
  rule: Pick<Rule, 'theatres' | 'theatreIds' | 'formats' | 'screens' | 'timeFrom' | 'timeTo' | 'dates'>,
): Session[] {
  return sessions.filter(
    (s) =>
      rule.dates.includes(s.date) &&
      s.avail > 0 &&
      matchesTheatre(s, rule.theatres, rule.theatreIds) &&
      matchesFormatOrScreen(s, rule.formats, rule.screens) &&
      matchesTime(s, rule.timeFrom, rule.timeTo),
  );
}

/** Validate user input and normalise it. Throws Error with a user-facing message. */
export function normaliseRuleInput(input: RuleInput) {
  const errors: string[] = [];
  const city = (input.city ?? '').trim().toLowerCase().replace(/\s+/g, '-');
  if (!city) errors.push('City is required');
  if (!(input.movieQuery ?? '').trim()) errors.push('Movie name is required');
  const dates = [...new Set(input.dates ?? [])].sort();
  if (!dates.length) errors.push('Pick at least one date');
  for (const d of dates) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) errors.push(`Bad date "${d}"`);
  }
  const timeFrom = input.timeFrom || null;
  const timeTo = input.timeTo || null;
  if ((timeFrom && !timeTo) || (!timeFrom && timeTo)) errors.push('Give both a start and end time');
  if (timeFrom && timeTo) {
    try {
      if (toMinutes(timeFrom) > toMinutes(timeTo)) errors.push('Start time must be before end time');
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  const intervalMin = Number(input.intervalMin ?? 2);
  if (![1, 2, 5].includes(intervalMin)) errors.push('Interval must be 1, 2 or 5 minutes');
  if (errors.length) throw new ValidationError(errors.join('; '));
  const list = (xs?: string[]) => [...new Set((xs ?? []).map((x) => String(x).trim()).filter(Boolean))];
  const screens: ScreenPick[] = (input.screens ?? [])
    .filter((p) => p && p.cinemaId && p.screen)
    .map((p) => ({ cinemaId: String(p.cinemaId), cinema: String(p.cinema ?? ''), screen: String(p.screen) }));
  const hasMovie = Boolean(input.movieId && input.movieSlug);
  return {
    name: (input.name ?? '').trim(),
    city,
    movieQuery: input.movieQuery.trim(),
    movieId: hasMovie ? String(input.movieId) : null,
    movieSlug: hasMovie ? String(input.movieSlug) : null,
    movieTitle: hasMovie ? String(input.movieTitle || input.movieQuery).trim() : null,
    dates,
    theatres: list(input.theatres),
    theatreIds: list(input.theatreIds),
    formats: list(input.formats),
    screens,
    timeFrom,
    timeTo,
    intervalMin,
  };
}
