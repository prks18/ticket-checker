import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { collectFormatOptions, extractFeatures, extractNextData, parseCityCatalog, parseCitySitemap, parseMovieListing, parseSessions, moviePageUrl, norm, cityLabel } from '../server/district.ts';
import { filterSessions, matchesFormat, matchesFormatOrScreen, matchesScreens, matchesTheatre, matchesTime, normaliseRuleInput, ValidationError } from '../server/matcher.ts';
import type { Session } from '../server/types.ts';

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8');

test('parses Dune: Part Three sessions for Bengaluru, 16 Dec 2026', () => {
  const sessions = parseSessions(extractNextData(fixture('dune-bengaluru.html')), 'bengaluru', '2026-12-16');
  assert.ok(sessions.length > 0, 'expected sessions');
  // De-duplicated: every session id appears once.
  assert.equal(new Set(sessions.map((s) => s.sessionId)).size, sessions.length);
  const pvr = sessions.find((s) => s.cinema.includes('PVR VR, Whitefield'));
  assert.ok(pvr, 'PVR VR Whitefield present');
  assert.equal(pvr.time, '19:10');
  assert.equal(pvr.timeText, '07:10 PM');
  assert.equal(pvr.format, 'IMAX 2D');
  assert.ok(pvr.tags.includes('IMAX'));
  assert.equal(pvr.screen, 'AUDI 03');
  assert.equal(pvr.date, '2026-12-16');
  assert.equal(pvr.minPrice, 1200);
  assert.ok(pvr.avail >= 0 && pvr.total > 0);
  assert.ok(sessions.every((s) => s.date === '2026-12-16'));
  assert.ok(sessions.every((s) => s.cityKey === 'bengaluru'));
});

test('booking links match the seat-layout links District publishes on the page', () => {
  const html = fixture('dune-bengaluru.html');
  const published = new Set(
    [...html.matchAll(/https:\/\/www\.district\.in\/movies\/seat-layout\/[^"\\<> ]+/g)].map((m) => m[0].split('\\u0026')[0].split('&')[0]),
  );
  const sessions = parseSessions(extractNextData(html), 'bengaluru', '2026-12-16', '207332');
  assert.ok(sessions.length > 0);
  for (const s of sessions) {
    assert.ok(s.bookingUrl, `session ${s.sessionId} has a booking url`);
    assert.ok(published.has(s.bookingUrl.split('&')[0]), `link for session ${s.sessionId} is one District publishes`);
    assert.ok(s.bookingUrl.endsWith('&contentid=207332'));
  }
});

test('a date with no shows returns an empty list, not an error', () => {
  const sessions = parseSessions(extractNextData(fixture('dune-bengaluru.html')), 'bengaluru', '2030-01-01');
  assert.deepEqual(sessions, []);
});

test('other-city cinemas are ignored', () => {
  const sessions = parseSessions(extractNextData(fixture('dune-bengaluru.html')), 'mumbai', '2026-12-16');
  assert.deepEqual(sessions, []);
});

test('movie listing yields id + slug pairs', () => {
  const movies = parseMovieListing(fixture('movies-listing.html'));
  assert.ok(movies.length > 20);
  const dune = movies.find((m) => m.id === '207332');
  assert.ok(dune, 'Dune: Part Three in listing');
  assert.equal(dune.slug, 'dune-part-three');
  assert.equal(new Set(movies.map((m) => m.id)).size, movies.length);
});

test('page URL builder', () => {
  assert.equal(
    moviePageUrl({ slug: 'dune-part-three', id: '207332' }, 'bengaluru', '2026-12-16'),
    'https://www.district.in/movies/dune-part-three-movie-tickets-in-bengaluru-MV207332?fromdate=2026-12-16',
  );
});

const base: Session = {
  sessionId: '1', cinema: 'PVR Forum Mall', cinemaAddress: '', cityKey: 'bengaluru', cinemaId: '1022297', date: '2026-12-16',
  time: '19:10', timeText: '07:10 PM', screen: 'AUDI 03', format: 'IMAX 2D', tags: ['IMAX', 'IMAX 2D', 'English'], features: ['IMAX'],
  language: 'English', avail: 10, total: 100, minPrice: 300, bookingUrl: null,
};

test('format filter: IMAX, 4DX and screen numbers', () => {
  assert.ok(matchesFormat(base, ['IMAX']));
  assert.ok(matchesFormat(base, ['imax']));
  assert.ok(!matchesFormat(base, ['4DX']));
  assert.ok(matchesFormat(base, ['Audi 3']));
  assert.ok(matchesFormat(base, ['Audi 03']));
  assert.ok(!matchesFormat(base, ['Audi 1']));
  assert.ok(matchesFormat(base, []));
});

test('time window is inclusive', () => {
  assert.ok(matchesTime(base, '18:00', '22:00'));
  assert.ok(matchesTime(base, '19:10', '19:10'));
  assert.ok(!matchesTime(base, '20:00', '23:59'));
  assert.ok(matchesTime(base, null, null));
});

test('filterSessions requires availability, date and all filters', () => {
  const rule = { dates: ['2026-12-16'], theatres: ['forum'], theatreIds: [], formats: ['imax'], screens: [], timeFrom: '18:00', timeTo: '22:00' };
  assert.equal(filterSessions([base], rule).length, 1);
  assert.equal(filterSessions([{ ...base, avail: 0 }], rule).length, 0);
  assert.equal(filterSessions([{ ...base, date: '2026-12-17' }], rule).length, 0);
  assert.equal(filterSessions([{ ...base, cinema: 'INOX Lido' }], rule).length, 0);
});

test('title normalisation strips punctuation and case', () => {
  assert.equal(norm('Dune: Part Three'), 'dunepartthree');
});

test('rule validation', () => {
  const ok = normaliseRuleInput({ city: 'Bengaluru', movieQuery: 'dune', dates: ['2026-12-16'], intervalMin: 2 });
  assert.equal(ok.city, 'bengaluru');
  assert.throws(() => normaliseRuleInput({ city: '', movieQuery: '', dates: [] }), ValidationError);
  assert.throws(() => normaliseRuleInput({ city: 'x', movieQuery: 'y', dates: ['2026-12-16'], timeFrom: '20:00', timeTo: '10:00' }), ValidationError);
  assert.throws(() => normaliseRuleInput({ city: 'x', movieQuery: 'y', dates: ['2026-12-16'], intervalMin: 3 }), ValidationError);
});

// ---------- dropdown data ----------

test('extractFeatures normalises District format labels', () => {
  assert.deepEqual(extractFeatures('IMAX 2D', 'IMAX'), ['IMAX']);
  assert.deepEqual(extractFeatures('4DX-2D', ''), ['4DX']);
  assert.deepEqual(extractFeatures('ICE 2D', 'RECLINERS'), ['ICE', 'RECLINERS']);
  assert.deepEqual(extractFeatures('2D', ''), ['2D']);
  assert.deepEqual(extractFeatures('IMAX 3D', 'IMAX'), ['IMAX', '3D']);
  assert.deepEqual(extractFeatures('', ''), []);
  assert.deepEqual(extractFeatures('2D', 'ATMOS 4K DOLBY '), ['ATMOS 4K DOLBY']);
});

test('sessions carry cinema ids and features', () => {
  const sessions = parseSessions(extractNextData(fixture('dune-bengaluru.html')), 'bengaluru', '2026-12-16');
  const pvr = sessions.find((s) => s.cinema.includes('PVR VR, Whitefield'));
  assert.equal(pvr?.cinemaId, '1022272');
  assert.deepEqual(pvr?.features, ['IMAX']);
  assert.ok(sessions.every((s) => s.cinemaId));
  // a date can be omitted to read whatever date the page defaults to
  assert.ok(parseSessions(extractNextData(fixture('dune-bengaluru.html')), 'bengaluru').length >= sessions.length);
});

test('a "2D" pick means plain 2D, not IMAX 2D or 4DX', () => {
  assert.ok(!matchesFormat(base, ['2D']));
  assert.ok(matchesFormat({ ...base, format: '2D', tags: ['2D'], features: ['2D'], screen: 'AUDI 1' }, ['2D']));
  assert.ok(matchesFormat(base, ['IMAX']));
  assert.ok(!matchesFormat({ ...base, features: ['4DX'], format: '4DX-2D', tags: ['4DX-2D'] }, ['IMAX']));
});

test('theatre picks match by id, typed names by substring', () => {
  assert.ok(matchesTheatre(base, [], ['1022297']));
  assert.ok(!matchesTheatre(base, [], ['1022272']));
  assert.ok(matchesTheatre(base, ['forum'], []));
  assert.ok(!matchesTheatre(base, ['lido'], []));
  // ids win over names when both are present
  assert.ok(!matchesTheatre(base, ['forum'], ['1022272']));
});

test('screen picks are cinema-specific and alternative to format picks', () => {
  const pick = [{ cinemaId: '1022297', cinema: 'PVR Forum Mall', screen: 'Audi 3' }];
  assert.ok(matchesScreens(base, pick));
  assert.ok(!matchesScreens({ ...base, cinemaId: '1022272' }, pick), 'same screen name at another cinema must not match');
  assert.ok(!matchesScreens({ ...base, screen: 'AUDI 04' }, pick));
  // OR semantics: a 4DX show passes if 4DX is picked, even though the screen pick is elsewhere
  const fourDx = { ...base, features: ['4DX'], format: '4DX-2D', tags: ['4DX-2D'], screen: 'AUDI 09' };
  assert.ok(matchesFormatOrScreen(fourDx, ['4DX'], pick));
  assert.ok(matchesFormatOrScreen(base, ['4DX'], pick));
  assert.ok(!matchesFormatOrScreen({ ...fourDx, screen: 'AUDI 09' }, ['IMAX'], pick));
  assert.ok(matchesFormatOrScreen(base, [], []));
});

test('city catalog lists every cinema and now-showing movie', () => {
  const { cinemas, movies } = parseCityCatalog(extractNextData(fixture('cinemas-bengaluru.html')));
  assert.equal(cinemas.length, 57);
  assert.equal(new Set(cinemas.map((c) => c.id)).size, cinemas.length);
  const pvr = cinemas.find((c) => c.id === '1022272');
  assert.equal(pvr?.name, 'PVR VR, Whitefield Road, Bengaluru');
  assert.equal(pvr?.chain, 'PVR');
  assert.ok(pvr && pvr.movieIds.length > 0);
  const ramayana = movies.find((m) => m.id === '176276');
  assert.equal(ramayana?.title, 'Ramayana');
  assert.equal(ramayana?.slug, 'ramayana');
  assert.ok(movies.length > 20);
});

test('catalog cinema ids line up with show session cinema ids', () => {
  const { cinemas } = parseCityCatalog(extractNextData(fixture('cinemas-bengaluru.html')));
  const ids = new Set(cinemas.map((c) => c.id));
  const sessions = parseSessions(extractNextData(fixture('dune-bengaluru.html')), 'bengaluru', '2026-12-16');
  const unmatched = sessions.filter((s) => !ids.has(s.cinemaId));
  assert.equal(unmatched.length, 0, `sessions at unknown cinemas: ${unmatched.map((s) => s.cinema).join(', ')}`);
});

test('format options come from shows, with a baseline for the rest', () => {
  const sessions = parseSessions(extractNextData(fixture('dune-bengaluru.html')), 'bengaluru', '2026-12-16');
  const opts = collectFormatOptions(sessions);
  assert.equal(opts.observed, true);
  assert.ok(opts.seen.includes('IMAX') && !opts.seen.includes('Dolby Atmos'), 'seen lists only formats on real shows');
  for (const f of ['IMAX', '4DX', 'ICE', 'RECLINERS']) assert.ok(opts.features.includes(f), `${f} offered`);
  assert.ok(opts.features.includes('Dolby Atmos'), 'baseline format still offered');
  assert.ok(opts.screens.some((s) => s.cinemaId === '1022272' && s.screen === 'AUDI 03'));
  const none = collectFormatOptions([]);
  assert.equal(none.observed, false);
  assert.ok(none.features.includes('IMAX'));
});

test('city list from the sitemap', () => {
  assert.deepEqual(parseCitySitemap(fixture('cinema-city-sitemap.xml')), ['bengaluru', 'delhi-ncr', 'kochi']);
  assert.equal(cityLabel('delhi-ncr'), 'Delhi NCR');
  assert.equal(cityLabel('bengaluru'), 'Bengaluru');
});

test('rule input keeps picked ids, screens and movie', () => {
  const n = normaliseRuleInput({
    city: 'Bengaluru', movieQuery: 'Dune: Part Three', movieId: '207332', movieSlug: 'dune-part-three', movieTitle: 'Dune: Part Three',
    dates: ['2026-12-16'], theatreIds: ['1022272', '1022272'], theatres: ['PVR VR'],
    formats: ['IMAX'], screens: [{ cinemaId: '1022272', cinema: 'PVR VR', screen: 'AUDI 03' }],
  });
  assert.equal(n.movieId, '207332');
  assert.deepEqual(n.theatreIds, ['1022272']);
  assert.equal(n.screens.length, 1);
  const free = normaliseRuleInput({ city: 'x', movieQuery: 'some movie', dates: ['2026-12-16'] });
  assert.equal(free.movieId, null);
});
