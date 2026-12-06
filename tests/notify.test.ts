import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import type { Session } from '../server/types.ts';

// A local stand-in for an ntfy server. Nothing in these tests contacts the real ntfy.sh.
type Hit = { headers: http.IncomingHttpHeaders; body: any };
const hits: Hit[] = [];
let respondWith = 200;
const fake = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    hits.push({ headers: req.headers, body: JSON.parse(raw) });
    res.writeHead(respondWith);
    res.end();
  });
});
fake.listen(0, '127.0.0.1');
await once(fake, 'listening');
const port = (fake.address() as { port: number }).port;

// config reads the environment when first imported, so set it before importing the notifier.
process.env.NTFY_TOPIC = 'district-test-topic';
process.env.NTFY_SERVER = `http://127.0.0.1:${port}/`; // trailing slash is tolerated
process.env.NTFY_TOKEN = 'tok_secret';
const { buildAlertText, buildNtfyBody, ntfyContent, sendNtfy } = await import('../server/notify.ts');
const { channelsConfigured } = await import('../server/config.ts');

const rule = { movieTitle: 'Dune: Part Three', movieQuery: 'dune', city: 'bengaluru', movieId: '207332', movieSlug: 'dune-part-three' };
const show = (i: number, over: Partial<Session> = {}): Session => ({
  sessionId: String(i), cinema: `Cinema Number ${i}, Some Road, Bengaluru`, cinemaAddress: '', cityKey: 'bengaluru', cinemaId: String(1000 + i),
  date: '2026-12-16', time: '19:10', timeText: '07:10 PM', screen: 'AUDI 1', format: 'IMAX 2D', tags: ['IMAX'], features: ['IMAX'], language: 'English',
  avail: 50, total: 100, minPrice: 500,
  bookingUrl: `https://www.district.in/movies/seat-layout/abc?encsessionid=${1000 + i}-${i}-xyz-${1000 + i}&freeseating=false&fromsessions=true&type=MOVIES&contentid=207332`,
  ...over,
});

test('ntfy counts as a configured channel when a topic is set', () => {
  assert.equal(channelsConfigured().ntfy, true);
});

test('ntfy alert is urgent, opens the booking page on tap and has Book / All shows buttons', () => {
  const matches = [show(1), show(2)];
  const body = buildNtfyBody(buildAlertText(rule, matches, 3000), ntfyContent(rule, matches));
  assert.equal(body.topic, 'district-test-topic');
  assert.equal(body.priority, 5);
  assert.ok(body.title.includes('Dune: Part Three') && body.title.includes('bookings open'));
  assert.equal(body.click, matches[0].bookingUrl);
  assert.deepEqual(body.actions?.map((a) => a.label), ['Book now', 'All shows']);
  assert.ok(body.actions?.every((a) => a.action === 'view' && a.url.startsWith('https://www.district.in/')));
  assert.equal(body.actions?.[1].url, 'https://www.district.in/movies/dune-part-three-movie-tickets-in-bengaluru-MV207332?fromdate=2026-12-16');
  assert.ok(body.tags.includes('rotating_light'));
  assert.ok(body.message.includes('Cinema Number 1') && body.message.includes('07:10 PM'));
});

test('a test alert has no tap target and normal priority', () => {
  const body = buildNtfyBody('hello');
  assert.equal(body.priority, 3);
  assert.equal('click' in body, false);
  assert.equal('actions' in body, false);
});

test('ntfy message stays within the 4096 byte limit however many shows match', () => {
  const many = Array.from({ length: 80 }, (_, i) => show(i + 1));
  const body = buildNtfyBody(buildAlertText(rule, many, 3000), ntfyContent(rule, many));
  assert.ok(Buffer.byteLength(body.message) < 4096);
});

test('Discord/Telegram text is capped and never cuts a link in half', () => {
  const many = Array.from({ length: 80 }, (_, i) => show(i + 1));
  const text = buildAlertText(rule, many, 1900);
  assert.ok(text.length <= 1900, `length ${text.length}`);
  assert.ok(text.includes('All shows:'));
  assert.ok(text.includes('more theatre/date group'));
  for (const line of text.split('\n').filter((l) => l.includes('Book:'))) {
    assert.match(line, /&contentid=207332$/, 'every link is complete');
  }
});

test('sendNtfy posts JSON to the server with the bearer token', async () => {
  hits.length = 0;
  respondWith = 200;
  const matches = [show(1)];
  const r = await sendNtfy(buildAlertText(rule, matches, 3000), ntfyContent(rule, matches));
  assert.deepEqual(r, { channel: 'ntfy', ok: true });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].headers.authorization, 'Bearer tok_secret');
  assert.equal(hits[0].headers['content-type'], 'application/json');
  assert.equal(hits[0].body.topic, 'district-test-topic');
  assert.equal(hits[0].body.priority, 5);
});

test('a rejected topic or token (403) is reported without retrying', async () => {
  hits.length = 0;
  respondWith = 403;
  const r = await sendNtfy('x');
  assert.equal(r.ok, false);
  assert.match(r.error ?? '', /403/);
  assert.equal(hits.length, 1);
});

test('server errors (500) are retried up to 3 attempts', async () => {
  hits.length = 0;
  respondWith = 500;
  const r = await sendNtfy('x');
  assert.equal(r.ok, false);
  assert.match(r.error ?? '', /500.*3 attempts/);
  assert.equal(hits.length, 3);
});

test.after(() => fake.close());
