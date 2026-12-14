const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3000),
  // Listen on localhost only unless told otherwise. Containers set HOST=0.0.0.0.
  host: env.HOST ?? '127.0.0.1',
  // When set, the whole dashboard and API ask for this password (HTTP Basic auth).
  auth: { user: env.DASHBOARD_USER ?? 'admin', password: env.DASHBOARD_PASSWORD ?? '' },
  dbPath: env.DB_PATH ?? 'data/watcher.db',
  userAgent:
    env.USER_AGENT ??
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
  telegram: {
    token: env.TELEGRAM_BOT_TOKEN ?? '',
    chatId: env.TELEGRAM_CHAT_ID ?? '',
  },
  discordWebhook: env.DISCORD_WEBHOOK_URL ?? '',
  ntfy: {
    server: (env.NTFY_SERVER ?? 'https://ntfy.sh').replace(/\/+$/, ''),
    // Topic can be set via the NTFY_TOPIC variable or from the dashboard at runtime.
    topic: env.NTFY_TOPIC ?? '',
    token: env.NTFY_TOKEN ?? '', // only for protected topics / self-hosted servers
  },
  // Delay between District requests within one check (ms), to stay polite.
  requestGapMs: 1500,
  requestTimeoutMs: 20_000,
};

// In-memory overrides applied from the dashboard (PUT /api/settings). Env vars are the baseline;
// once set in the UI they win for this process's lifetime. '' = "no override".
export const runtime = { ntfyTopic: '', discordWebhook: '' };

/** Active value of a setting: non-empty UI override wins, otherwise the env baseline. */
function pick(override: string, base: string): string {
  return override !== '' ? override : base;
}

export function effectiveNtfyTopic(): string {
  return pick(runtime.ntfyTopic, config.ntfy.topic);
}

export function effectiveDiscordWebhook(): string {
  return pick(runtime.discordWebhook, config.discordWebhook);
}

export function channelsConfigured() {
  return {
    telegram: Boolean(config.telegram.token && config.telegram.chatId),
    discord: Boolean(effectiveDiscordWebhook()),
    ntfy: Boolean(effectiveNtfyTopic()),
  };
}
