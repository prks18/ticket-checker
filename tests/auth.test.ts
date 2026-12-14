import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkBasicAuth, describeBasicAuth, isLockedOut, recordFailure, resetAuthState } from '../server/auth.ts';

const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');

test('basic auth accepts only the exact user and password', () => {
  assert.equal(checkBasicAuth(basic('admin', 's3cret'), 'admin', 's3cret'), true);
  assert.equal(checkBasicAuth(basic('admin', 's3cre'), 'admin', 's3cret'), false);
  assert.equal(checkBasicAuth(basic('root', 's3cret'), 'admin', 's3cret'), false);
  assert.equal(checkBasicAuth(basic('admin', ''), 'admin', 's3cret'), false);
  assert.equal(checkBasicAuth(undefined, 'admin', 's3cret'), false);
  assert.equal(checkBasicAuth('Bearer abc', 'admin', 's3cret'), false);
  assert.equal(checkBasicAuth('Basic !!!notbase64', 'admin', 's3cret'), false);
  // a password containing a colon still works
  assert.equal(checkBasicAuth(basic('admin', 'a:b:c'), 'admin', 'a:b:c'), true);
});

test('failed logins say why, without exposing the password', () => {
  assert.equal(describeBasicAuth(undefined, 'admin', 'pw'), 'no-credentials');
  assert.equal(describeBasicAuth('Bearer x', 'admin', 'pw'), 'malformed');
  assert.equal(describeBasicAuth(basic('root', 'pw'), 'admin', 'pw'), 'wrong-username');
  assert.equal(describeBasicAuth(basic('admin', 'bad'), 'admin', 'pw'), 'wrong-password');
  assert.equal(describeBasicAuth(basic('admin', 'pw'), 'admin', 'pw'), 'ok');
});

test('repeated wrong passwords lock an address out, then it expires', () => {
  resetAuthState();
  const t0 = 1_000_000;
  for (let i = 0; i < 7; i++) recordFailure('1.2.3.4', t0 + i);
  assert.equal(isLockedOut('1.2.3.4', t0 + 10), false, '7 failures is still allowed');
  recordFailure('1.2.3.4', t0 + 8);
  assert.equal(isLockedOut('1.2.3.4', t0 + 10), true, '8 failures locks out');
  assert.equal(isLockedOut('5.6.7.8', t0 + 10), false, 'other addresses are unaffected');
  assert.equal(isLockedOut('1.2.3.4', t0 + 11 * 60_000), false, 'lockout expires');
});

// ----- the real server, started in different configurations -----
async function start(env: Record<string, string>): Promise<{ proc: ChildProcess; base: string; out: () => string }> {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const dir = mkdtempSync(join(tmpdir(), 'tc-auth-'));
  const proc = spawn('node', ['server/index.ts'], {
    env: { ...process.env, PORT: String(port), DB_PATH: join(dir, 'w.db'), NTFY_TOPIC: '', DISCORD_WEBHOOK_URL: '', TELEGRAM_BOT_TOKEN: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let buf = '';
  proc.stdout!.on('data', (d) => (buf += d));
  proc.stderr!.on('data', (d) => (buf += d));
  for (let i = 0; i < 60 && !buf.includes('running at'); i++) {
    if (proc.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return { proc, base: `http://127.0.0.1:${port}`, out: () => buf };
}

test('refuses to listen on a public address without a password', async () => {
  const { proc, out } = await start({ HOST: '0.0.0.0', DASHBOARD_PASSWORD: '' });
  if (proc.exitCode === null) await once(proc, 'exit');
  assert.notEqual(proc.exitCode, 0);
  assert.match(out(), /Refusing to listen/);
});

test('with a password: the dashboard and API are protected, health is open', async () => {
  const { proc, base } = await start({ HOST: '127.0.0.1', DASHBOARD_PASSWORD: 'hunter2', DASHBOARD_USER: 'me' });
  try {
    const get = (path: string, auth?: string) => fetch(base + path, { headers: auth ? { Authorization: auth } : {} });
    for (const path of ['/', '/api/rules', '/api/config', '/api/logs']) {
      const r = await get(path);
      assert.equal(r.status, 401, `${path} needs a password`);
      assert.match(r.headers.get('www-authenticate') ?? '', /Basic/);
    }
    assert.equal((await get('/api/health')).status, 200, 'health check needs no password');
    assert.equal((await get('/api/rules', basic('me', 'wrong'))).status, 401);
    assert.equal((await get('/api/rules', basic('admin', 'hunter2'))).status, 401, 'wrong user');
    const ok = await get('/api/rules', basic('me', 'hunter2'));
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), []);
    // writes are protected too
    const post = await fetch(base + '/api/rules', { method: 'POST', body: '{}' });
    assert.equal(post.status, 401);
    // the live event stream works once authenticated
    const sse = await fetch(base + '/api/events', { headers: { Authorization: basic('me', 'hunter2') } });
    assert.equal(sse.status, 200);
    assert.match(sse.headers.get('content-type') ?? '', /text\/event-stream/);
    await sse.body?.cancel();
  } finally {
    proc.kill();
  }
});

test('too many wrong passwords get locked out, even with the right one afterwards', async () => {
  const { proc, base } = await start({ DASHBOARD_PASSWORD: 'hunter2' });
  try {
    for (let i = 0; i < 8; i++) {
      assert.equal((await fetch(base + '/api/rules', { headers: { Authorization: basic('admin', 'nope' + i) } })).status, 401);
    }
    const locked = await fetch(base + '/api/rules', { headers: { Authorization: basic('admin', 'hunter2') } });
    assert.equal(locked.status, 429);
    assert.equal((await fetch(base + '/api/health')).status, 200, 'health still answers');
  } finally {
    proc.kill();
  }
});

test('without a password on localhost it stays open, as before', async () => {
  const { proc, base } = await start({ DASHBOARD_PASSWORD: '' });
  try {
    assert.equal((await fetch(base + '/api/rules')).status, 200);
    assert.equal((await fetch(base + '/api/health')).status, 200);
  } finally {
    proc.kill();
  }
});
