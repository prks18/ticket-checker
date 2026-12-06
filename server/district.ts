// Talks to district.in. District is server-rendered Next.js: a plain GET returns the
// full page, with all showtimes embedded as JSON in <script id="__NEXT_DATA__">.
// No headless browser is needed.
import { config } from './config.ts';
import type { Session } from './types.ts';

export const BASE = 'https://www.district.in';

export class HttpError extends Error {
  status: number;
  constructor(status: number, url: string) {
    super(`HTTP ${status} for ${url}`);
    this.status = status;
  }
}

export async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': config.userAgent,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-IN,en;q=0.9',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(config.requestTimeoutMs),
  });
  if (!res.ok) throw new HttpError(res.status, url);
  return res.text();
}

// ---------- Movie listing & name resolution ----------

export interface MovieCandidate {
  id: string;
  slug: string;
  title: string;
  score?: number;
}

let listingCache: { at: number; movies: MovieCandidate[] } | null = null;
const LISTING_TTL_MS = 10 * 60_000;

export async function listMovies(): Promise<MovieCandidate[]> {
  if (listingCache && Date.now() - listingCache.at < LISTING_TTL_MS) return listingCache.movies;
  const html = await fetchText(`${BASE}/movies/`);
  const movies = parseMovieListing(html);
  listingCache = { at: Date.now(), movies };
  return movies;
}

export function parseMovieListing(html: string): MovieCandidate[] {
  const re = /district\.in\/movies\/([a-z0-9-]+?)-movie-tickets(?:-in-[a-z0-9-]+)?-MV(\d+)/g;
  const seen = new Map<string, MovieCandidate>();
  for (const m of html.matchAll(re)) {
    const [, slug, id] = m;
    if (!seen.has(id)) {
      seen.set(id, { id, slug, title: titleFromSlug(slug) });
    }
  }
  return [...seen.values()];
}

export function titleFromSlug(slug: string): string {
  return slug
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function lev(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

function similarity(query: string, title: string): number {
  const nq = norm(query);
  const nt = norm(title);
  if (!nq || !nt) return 0;
  if (nq === nt) return 1;
  if (nt.includes(nq) || nq.includes(nt)) return 0.9;
  const editSim = 1 - lev(nq, nt) / Math.max(nq.length, nt.length);
  const qTokens = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const tTokens = title.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  let hits = 0;
  for (const q of qTokens) {
    if (tTokens.some((t) => t === q || (q.length >= 4 && lev(q, t) <= 1))) hits++;
  }
  const tokenSim = hits / Math.max(qTokens.length, tTokens.length, 1);
  return Math.max(editSim, tokenSim);
}

/** Resolve a free-text movie name (or a District URL / MV id) to a movie. */
export async function resolveMovie(
  query: string,
): Promise<{ best: MovieCandidate | null; candidates: MovieCandidate[] }> {
  const q = query.trim();
  const urlMatch = q.match(/\/movies\/([a-z0-9-]+?)-movie-tickets(?:-in-[a-z0-9-]+)?-MV(\d+)/i);
  if (urlMatch) {
    const direct: MovieCandidate = {
      slug: urlMatch[1],
      id: urlMatch[2],
      title: titleFromSlug(urlMatch[1]),
      score: 1,
    };
    return { best: direct, candidates: [direct] };
  }
  const movies = await listMovies();
  const idMatch = q.match(/^MV?(\d+)$/i);
  if (idMatch) {
    const hit = movies.find((m) => m.id === idMatch[1]) ?? null;
    return { best: hit, candidates: hit ? [hit] : [] };
  }
  const scored = movies
    .map((m) => ({ ...m, score: similarity(q, m.title) }))
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const candidates = scored.slice(0, 5);
  const best = scored[0] && (scored[0].score ?? 0) >= 0.6 ? scored[0] : null;
  return { best, candidates };
}

// ---------- Showtimes ----------

export function moviePageUrl(movie: { slug: string; id: string }, city: string, date?: string) {
  const u = `${BASE}/movies/${movie.slug}-movie-tickets-in-${city}-MV${movie.id}`;
  return date ? `${u}?fromdate=${date}` : u;
}

export function extractNextData(html: string): unknown {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('__NEXT_DATA__ not found (page layout may have changed)');
  return JSON.parse(m[1]);
}

/**
 * Walk the page JSON for cinema objects (have `cinemaInfo` and a `sessions` array).
 * District repeats the same cinemas in several state trees, so results are deduped.
 */
export function parseSessions(data: unknown, city: string, date?: string, contentId?: string): Session[] {
  const out = new Map<string, Session>();
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    if (obj.cinemaInfo && typeof obj.cinemaInfo === 'object' && Array.isArray(obj.sessions)) {
      const info = obj.cinemaInfo as Record<string, string>;
      if (info.cityKey && info.cityKey !== city) return; // fallback/other-city cinema
      for (const s of obj.sessions as Record<string, unknown>[]) {
        const session = toSession(s, info, String(obj.id ?? ''), date, contentId);
        if (session && !out.has(session.sessionId)) out.set(session.sessionId, session);
      }
      return;
    }
    for (const v of Object.values(obj)) visit(v);
  };
  visit(data);
  return [...out.values()].sort((a, b) => a.cinema.localeCompare(b.cinema) || a.time.localeCompare(b.time));
}

function toSession(
  s: Record<string, unknown>,
  info: Record<string, string>,
  cinemaObjId: string,
  date: string | undefined,
  contentId?: string,
): Session | null {
  if (date && s.showDate !== date) return null;
  const local = String(s.showTimeLocal ?? '');
  const tm = local.match(/T(\d{2}):(\d{2})/);
  const time = tm ? `${tm[1]}:${tm[2]}` : '';
  const screen = String(s.audi ?? '');
  const format = String(s.scrnFmt ?? '');
  const premium = String(s.premiumLabel ?? '');
  const language = String(s.lang ?? '');
  const subtitle = String(s.subtitle ?? '');
  const tags = [...new Set([format, premium, language, subtitle ? `${subtitle} subtitles` : ''].filter(Boolean))];
  const areas = Array.isArray(s.areas) ? (s.areas as { price?: number }[]) : [];
  const prices = areas.map((a) => a.price).filter((p): p is number => typeof p === 'number');
  // District's session objects carry no URL; the seat-layout link is derived from
  // format id (fid), cinema id (cid), session id (sid) and movie code (mid).
  // Verified against all 34 links District itself publishes on the page.
  const sid = String(s.sid ?? '');
  const cid = String(s.cid ?? '');
  const fid = String(s.fid ?? s.mcd ?? '').toLowerCase();
  const mid = String(s.mid ?? '').toLowerCase();
  const url =
    sid && cid && fid && mid
      ? `${BASE}/movies/seat-layout/${fid}?encsessionid=${cid}-${sid}-${mid}-${cid}&freeseating=false&fromsessions=true&type=MOVIES${contentId ? `&contentid=${contentId}` : ''}`
      : null;
  return {
    sessionId: String(s.sid ?? `${info.name}|${local}|${screen}`),
    cinema: info.name ?? '',
    cinemaAddress: info.address ?? '',
    cityKey: info.cityKey ?? '',
    cinemaId: cid || cinemaObjId,
    date: String(s.showDate ?? date ?? ''),
    time,
    timeText: String(s.showTimeText ?? time),
    screen,
    format,
    tags,
    features: extractFeatures(format, premium),
    language,
    avail: Number(s.avail ?? 0),
    total: Number(s.total ?? 0),
    minPrice: prices.length ? Math.min(...prices) : null,
    bookingUrl: url && url.startsWith('http') ? url : url ? `${BASE}${url}` : null,
  };
}

/** Fetch and parse all sessions for one movie/city/date. */
export async function fetchSessions(
  movie: { slug: string; id: string },
  city: string,
  date?: string,
): Promise<{ sessions: Session[]; pageUrl: string }> {
  const pageUrl = moviePageUrl(movie, city, date);
  const html = await fetchText(pageUrl);
  const sessions = parseSessions(extractNextData(html), city, date, movie.id);
  return { sessions, pageUrl };
}

// ---------- Format features ----------

const DIMENSIONS = new Set(['2D', '3D']);

/**
 * Turn District's format labels into comparable features, so a "2D" pick means plain 2D
 * and not "IMAX 2D": "IMAX 2D" -> ["IMAX"], "4DX-2D" -> ["4DX"], "ICE 2D" -> ["ICE"],
 * "2D" -> ["2D"], "IMAX 3D" -> ["IMAX", "3D"]. premiumLabel (e.g. RECLINERS) is added.
 */
export function extractFeatures(format: string, premium = ''): string[] {
  const tokens = format.split(/[\s-]+/).filter(Boolean);
  const main = tokens.filter((t) => !DIMENSIONS.has(t.toUpperCase()));
  const dims = tokens.filter((t) => DIMENSIONS.has(t.toUpperCase())).map((t) => t.toUpperCase());
  const out: string[] = [];
  const add = (f: string) => {
    if (f && !out.some((o) => o.toLowerCase() === f.toLowerCase())) out.push(f);
  };
  if (main.length) add(main.join(' '));
  const label = premium.trim();
  if (label && label !== 'undefined' && label !== 'null') add(label);
  for (const d of dims) if (d === '3D' || !out.length) add(d);
  return out;
}

/** Common formats shown before a movie has shows, so you can still pick one in advance. */
export const BASELINE_FEATURES = ['IMAX', '4DX', 'ICE', 'ScreenX', 'MX4D', 'PXL', 'Dolby Cinema', 'Dolby Atmos', 'Recliners', '3D', '2D'];

// ---------- City list, cinemas and movies ----------

interface Cached<T> {
  at: number;
  value: T;
}
const cache = new Map<string, Cached<unknown>>();
async function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key) as Cached<T> | undefined;
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

export interface City {
  slug: string;
  label: string;
  popular: boolean;
}

const POPULAR_CITIES = ['bengaluru', 'chennai', 'delhi-ncr', 'hyderabad', 'mumbai', 'pune', 'kochi', 'trivandrum', 'jaipur', 'lucknow', 'vizag', 'guntur'];

export function cityLabel(slug: string): string {
  return titleFromSlug(slug).replace(/\bNcr\b/, 'NCR');
}

export function parseCitySitemap(xml: string): string[] {
  const slugs = new Set<string>();
  for (const m of xml.matchAll(/\/movies\/cinemas-in-([a-z0-9-]+)</g)) slugs.add(m[1]);
  return [...slugs];
}

export async function listCities(): Promise<City[]> {
  const slugs = await cached('cities', 24 * 3600_000, async () =>
    parseCitySitemap(await fetchText('https://cdn.district.in/sitemap/sitemap-cinema-city.xml')),
  ).catch(() => [] as string[]);
  const all = new Set([...POPULAR_CITIES, ...slugs]);
  const rank = (s: string) => (POPULAR_CITIES.includes(s) ? POPULAR_CITIES.indexOf(s) : 999);
  return [...all]
    .map((slug) => ({ slug, label: cityLabel(slug), popular: POPULAR_CITIES.includes(slug) }))
    .sort((a, b) => rank(a.slug) - rank(b.slug) || a.label.localeCompare(b.label));
}

export interface CatalogCinema {
  id: string;
  name: string;
  address: string;
  chain: string;
  movieIds: string[]; // movies this cinema is currently listing
}

export interface CatalogMovie {
  id: string;
  slug: string;
  title: string;
}

/** Cinemas and now-showing movies from District's /movies/cinemas-in-<city> page. */
export function parseCityCatalog(data: unknown): { cinemas: CatalogCinema[]; movies: CatalogMovie[] } {
  const cinemas = new Map<string, CatalogCinema>();
  const movies = new Map<string, CatalogMovie>();
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    const cd = (o.ItemDetails as { CinemaData?: Record<string, unknown> } | undefined)?.CinemaData;
    if (o.entity_type === 'cinema' && cd) {
      const id = String(o.entity_id ?? cd.cinema_id ?? '');
      if (id) {
        const entry = cinemas.get(id) ?? {
          id,
          name: String(cd.cinema_name ?? ''),
          address: String(cd.address ?? ''),
          chain: String(cd.chain ?? ''),
          movieIds: [],
        };
        for (const child of (o.children as unknown[] | undefined) ?? []) {
          const md = (child as { ItemDetails?: { MovieData?: Record<string, unknown> } }).ItemDetails?.MovieData;
          if (!md) continue;
          const mid = String(md.movie_id ?? '');
          if (!mid) continue;
          if (!entry.movieIds.includes(mid)) entry.movieIds.push(mid);
          if (!movies.has(mid)) {
            const url = String(md.web_url ?? '');
            const slug =
              url.match(/\/movies\/([a-z0-9-]+?)-movie-tickets(?:-in-[a-z0-9-]+)?-MV\d+/)?.[1] ??
              String(md.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
            movies.set(mid, { id: mid, slug, title: String(md.name ?? slug) });
          }
        }
        cinemas.set(id, entry);
      }
      return;
    }
    for (const v of Object.values(o)) visit(v);
  };
  visit(data);
  return {
    cinemas: [...cinemas.values()].sort((a, b) => a.chain.localeCompare(b.chain) || a.name.localeCompare(b.name)),
    movies: [...movies.values()].sort((a, b) => a.title.localeCompare(b.title)),
  };
}

export async function fetchCatalog(city: string) {
  return cached(`catalog:${city}`, 15 * 60_000, async () => {
    const html = await fetchText(`${BASE}/movies/cinemas-in-${city}`);
    const { cinemas, movies } = parseCityCatalog(extractNextData(html));
    if (!cinemas.length) throw new Error(`District has no cinema listings for "${city}"`);
    return { cinemas, movies };
  });
}

// ---------- Format / screen options for a movie ----------

export interface FormatOptions {
  features: string[]; // seen features first, then the baseline list
  seen: string[]; // features actually present on the movie's shows
  screens: { cinemaId: string; cinema: string; screen: string }[];
  observed: boolean; // false when the movie has no shows yet and only the baseline list is returned
}

export function collectFormatOptions(sessions: Session[]): FormatOptions {
  const seen = new Map<string, string>();
  for (const s of sessions) for (const f of s.features) if (!seen.has(f.toLowerCase())) seen.set(f.toLowerCase(), f);
  const observed = [...seen.values()];
  const baseline = BASELINE_FEATURES.filter((f) => !seen.has(f.toLowerCase()));
  const screens = new Map<string, { cinemaId: string; cinema: string; screen: string }>();
  for (const s of sessions) {
    if (!s.screen) continue;
    screens.set(`${s.cinemaId}|${s.screen}`, { cinemaId: s.cinemaId, cinema: s.cinema, screen: s.screen });
  }
  observed.sort((a, b) => a.localeCompare(b));
  return {
    features: [...observed, ...baseline],
    seen: observed,
    screens: [...screens.values()].sort((a, b) => a.cinema.localeCompare(b.cinema) || a.screen.localeCompare(b.screen)),
    observed: observed.length > 0,
  };
}

/** Looks at the movie's pages for the picked dates (max 3) to learn which formats/screens exist. */
export async function fetchFormatOptions(movie: { slug: string; id: string }, city: string, dates: string[]): Promise<FormatOptions> {
  const picked = dates.length ? dates.slice(0, 3) : [undefined];
  const sessions: Session[] = [];
  for (const date of picked) {
    const part = await cached(`fmt:${city}:${movie.id}:${date ?? 'default'}`, 5 * 60_000, async () => (await fetchSessions(movie, city, date)).sessions);
    sessions.push(...part);
  }
  return collectFormatOptions(sessions);
}
