import { timingSafeEqual, createHash } from 'node:crypto';

/** Compare without leaking length or content through timing. */
function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

export type AuthResult = 'ok' | 'no-credentials' | 'malformed' | 'wrong-username' | 'wrong-password';

/** Explains the outcome of a Basic auth header. Never returns or logs the password itself. */
export function describeBasicAuth(header: string | undefined, user: string, password: string): AuthResult {
  if (!header) return 'no-credentials';
  if (!header.startsWith('Basic ')) return 'malformed';
  const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  const i = decoded.indexOf(':');
  if (i < 0) return 'malformed';
  const okUser = safeEqual(decoded.slice(0, i), user);
  const okPass = safeEqual(decoded.slice(i + 1), password);
  if (okUser && okPass) return 'ok';
  return okUser ? 'wrong-password' : 'wrong-username';
}

/** True when an `Authorization: Basic ...` header carries the right user and password. */
export function checkBasicAuth(header: string | undefined, user: string, password: string): boolean {
  return describeBasicAuth(header, user, password) === 'ok';
}

/**
 * Slows down password guessing: after MAX_FAILURES wrong attempts from one address
 * further attempts are refused until the window passes.
 */
const MAX_FAILURES = 8;
const WINDOW_MS = 10 * 60_000;
const failures = new Map<string, { count: number; first: number }>();

export function isLockedOut(ip: string, now = Date.now()): boolean {
  const f = failures.get(ip);
  if (!f) return false;
  if (now - f.first > WINDOW_MS) {
    failures.delete(ip);
    return false;
  }
  return f.count >= MAX_FAILURES;
}

export function recordFailure(ip: string, now = Date.now()) {
  const f = failures.get(ip);
  if (!f || now - f.first > WINDOW_MS) failures.set(ip, { count: 1, first: now });
  else f.count++;
}

export function clearFailures(ip: string) {
  failures.delete(ip);
}

export function resetAuthState() {
  failures.clear();
}
