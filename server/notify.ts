import { config, effectiveDiscordWebhook, effectiveNtfyTopic } from './config.ts';
import { BASE, titleFromSlug } from './district.ts';
import type { Rule, Session } from './types.ts';

const DISCORD_LIMIT = 1900; // hard limit is 2000 chars
const TELEGRAM_LIMIT = 4000; // hard limit is 4096 chars

type AlertRule = Pick<Rule, 'movieTitle' | 'movieQuery' | 'city' | 'movieId' | 'movieSlug'>;

function movieLink(rule: AlertRule, date?: string) {
  if (!rule.movieId || !rule.movieSlug) return BASE;
  const u = `${BASE}/movies/${rule.movieSlug}-movie-tickets-in-${rule.city}-MV${rule.movieId}`;
  return date ? `${u}?fromdate=${date}` : u;
}

/**
 * Plain-text alert shared by Telegram and Discord. Each theatre/date block carries a
 * direct seat-layout link for its first matching show; a final line links the full
 * show list. Whole blocks are dropped (never cut mid-link) to fit `limit`.
 */
export function buildAlertText(rule: AlertRule, matches: Session[], limit = DISCORD_LIMIT): string {
  const title = rule.movieTitle ?? rule.movieQuery;
  const header = `🎬 Bookings open: ${title} (${titleFromSlug(rule.city)})`;
  const groups = new Map<string, Session[]>();
  for (const s of matches) {
    const key = `${s.date} · ${s.cinema}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const blocks: string[] = [];
  for (const [key, group] of groups) {
    const lines = [key];
    for (const s of group) {
      const price = s.minPrice ? ` from ₹${s.minPrice}` : '';
      const screen = s.screen && s.format ? ` · ${s.screen}` : '';
      lines.push(`  ${s.timeText} · ${s.format || s.screen}${screen} · ${s.avail} seats${price}`);
    }
    const link = group.find((s) => s.bookingUrl)?.bookingUrl;
    if (link) lines.push(`  Book: ${link}`);
    blocks.push(lines.join('\n'));
  }
  const footer = `All shows: ${movieLink(rule, matches[0]?.date)}`;
  const parts: string[] = [];
  let used = header.length + footer.length + 8;
  let dropped = 0;
  for (const b of blocks) {
    if (used + b.length + 2 > limit) {
      dropped++;
      continue;
    }
    parts.push(b);
    used += b.length + 2;
  }
  const more = dropped ? `\n…plus ${dropped} more theatre/date group(s), see "All shows" link above` : '';
  return [header, '', ...parts.flatMap((p) => [p, '']), `${footer}${more}`].join('\n').replace(/\n{3,}/g, '\n\n');
}

/** Extra, ntfy-specific content: a title and tap targets for the phone notification. */
export interface NtfyContent {
  title: string;
  click?: string; // opened when the notification is tapped
  actions?: { label: string; url: string }[]; // up to 3 buttons
  priority?: 1 | 2 | 3 | 4 | 5; // 5 = urgent (makes noise, can bypass Do Not Disturb)
}

export function ntfyContent(rule: AlertRule, matches: Session[]): NtfyContent {
  const first = matches.find((s) => s.bookingUrl)?.bookingUrl;
  const all = movieLink(rule, matches[0]?.date);
  return {
    title: `🎬 ${rule.movieTitle ?? rule.movieQuery} bookings open`,
    click: first ?? all,
    actions: [
      ...(first ? [{ label: 'Book now', url: first }] : []),
      { label: 'All shows', url: all },
    ],
    priority: 5,
  };
}

export interface ChannelResult {
  channel: 'telegram' | 'discord' | 'ntfy';
  ok: boolean;
  error?: string;
}

const RETRY_DELAYS_MS = [1_000, 4_000]; // up to 3 attempts in total
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** POST JSON, retrying transient failures (network errors, 429, 5xx). */
async function postWithRetry(channel: ChannelResult['channel'], url: string, body: unknown, headers: Record<string, string> = {}): Promise<ChannelResult> {
  let lastError = '';
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(config.requestTimeoutMs),
      });
      if (res.ok) return { channel, ok: true };
      lastError = `HTTP ${res.status}`;
      // 4xx other than 429 means bad token/chat/URL: retrying won't help.
      if (res.status !== 429 && res.status < 500) return { channel, ok: false, error: lastError };
    } catch (e) {
      lastError = (e as Error).message;
    }
    if (attempt < RETRY_DELAYS_MS.length) await sleep(RETRY_DELAYS_MS[attempt]);
  }
  return { channel, ok: false, error: `${lastError} (after ${RETRY_DELAYS_MS.length + 1} attempts)` };
}

export async function sendTelegram(text: string): Promise<ChannelResult> {
  if (!config.telegram.token || !config.telegram.chatId) return { channel: 'telegram', ok: false, error: 'not configured' };
  return postWithRetry('telegram', `https://api.telegram.org/bot${config.telegram.token}/sendMessage`, {
    chat_id: config.telegram.chatId,
    text: text.slice(0, TELEGRAM_LIMIT),
    disable_web_page_preview: true, // many links in one message would render a wall of previews
  });
}

export async function sendDiscord(text: string): Promise<ChannelResult> {
  const webhook = effectiveDiscordWebhook();
  if (!webhook) return { channel: 'discord', ok: false, error: 'not configured' };
  return postWithRetry('discord', webhook, { content: text.slice(0, 2000), flags: 4 /* suppress embeds */ });
}

/**
 * ntfy (https://ntfy.sh): a push to the ntfy phone app. Uses ntfy's JSON publish API, which
 * allows emoji in titles and tap actions. Anyone who knows the topic name can read it on a
 * public server, so use a long random topic (or a token / self-hosted server).
 */
export function buildNtfyBody(text: string, content?: NtfyContent) {
  return {
    topic: effectiveNtfyTopic(),
    title: content?.title ?? 'District Watcher',
    message: text.slice(0, 3500), // ntfy's limit is 4096 bytes
    priority: content?.priority ?? 3,
    tags: content?.priority === 5 ? ['movie_camera', 'rotating_light'] : ['movie_camera'],
    ...(content?.click ? { click: content.click } : {}),
    ...(content?.actions?.length
      ? { actions: content.actions.slice(0, 3).map((a) => ({ action: 'view', label: a.label, url: a.url })) }
      : {}),
  };
}

export async function sendNtfy(text: string, content?: NtfyContent): Promise<ChannelResult> {
  if (!effectiveNtfyTopic()) return { channel: 'ntfy', ok: false, error: 'not configured' };
  return postWithRetry('ntfy', config.ntfy.server, buildNtfyBody(text, content), config.ntfy.token ? { Authorization: `Bearer ${config.ntfy.token}` } : {});
}

/** Send to every configured external channel. Failures are returned, never thrown. */
export async function sendExternal(text: string, ntfy?: NtfyContent): Promise<ChannelResult[]> {
  return Promise.all([sendTelegram(text), sendDiscord(text), sendNtfy(text, ntfy)]);
}
