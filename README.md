# District Watcher

A small local app that watches [district.in](https://www.district.in/movies/) and alerts you the moment movie bookings open for your preferences: city, movie, dates, theatre, screen/format and showtime window.

It runs on your Mac, has a browser dashboard, and can send alerts to Telegram, Discord and/or the ntfy phone app so you hear about it when you're away from the desk.

## How it works (recon summary)

- district.in is server-rendered Next.js. A plain HTTP GET returns the full page, and all showtimes are embedded as JSON in `<script id="__NEXT_DATA__">`. No headless browser is needed.
- Per movie, city and date the page is `https://www.district.in/movies/<slug>-movie-tickets-in-<city>-MV<id>?fromdate=YYYY-MM-DD`.
- The dropdowns are filled from District too: `/movies/cinemas-in-<city>` lists a city's cinemas (ids match the `cid` on shows) and the movies showing there, and District's sitemap lists the cities. Format and screen options come from the movie's own shows on your picked dates.
- Each check fetches one page per date in the rule, parses the sessions (theatre, screen, format, time, seats available, price), and applies your filters.
- Polling is every 1, 2 or 5 minutes with ±20% random jitter.

**Be considerate:** `district.in/robots.txt` disallows query strings, and this app uses one. It is a personal, low-rate poll: one request per rule per date, at your chosen interval, with a 1.5 s gap between dates. Please don't crank the interval down or run many rules against the site.

## Setup (macOS)

Requirements: Node.js 23.6 or newer (tested on Node 26).

```bash
cd ticketchecker
cp .env.example .env        # optional: fill in Telegram / Discord details
npm install
npm start                   # builds the UI and starts the server
```

Open <http://localhost:3000>.

`npm start` builds the dashboard into `web/dist` and runs the server. For UI development run `npm run server` in one terminal and `npm run dev:web` in another (UI on <http://localhost:5173>, proxying `/api`).

### Telegram

1. In Telegram, message **@BotFather**, send `/newbot`, and copy the token into `TELEGRAM_BOT_TOKEN`.
2. Send any message to your new bot.
3. Open `https://api.telegram.org/bot<TOKEN>/getUpdates` and copy `message.chat.id` into `TELEGRAM_CHAT_ID`.

### Discord

Channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL into `DISCORD_WEBHOOK_URL`.

### ntfy (phone push)

[ntfy](https://ntfy.sh) sends a push notification to a free phone app, with no account or bot to set up.

1. Install the **ntfy** app (iOS or Android) and subscribe to a topic name that only you know, e.g. `district-watch-7f3k9x2m4q8w`.
2. Put the same name in `NTFY_TOPIC` in `.env`.

Alerts arrive as urgent notifications (priority 5, which makes noise and can bypass Do Not Disturb if you allow it in the app). Tapping one opens the booking page for the first matching show, and it has "Book now" and "All shows" buttons.

On the public ntfy.sh server, anyone who knows your topic name can read it, so keep it long and random. The alert only contains the movie, theatre, times and booking links. For privacy, run your own ntfy server and set `NTFY_SERVER` and `NTFY_TOKEN`.

Restart the server after editing `.env`. Use **Send test alert** on the dashboard to check the channels.

## Running it 24/7 (deploy)

Your Mac sleeping pauses the checks, so for always-on alerts run it on a small hosted machine. It needs a **process that stays running** and a **disk that persists** (it polls on timers and stores rules in SQLite), so it fits a container host like [Fly.io](https://fly.io), Railway or Render. Serverless platforms such as Vercel and Netlify don't fit as it is.

**Set a password first.** A hosted copy is reachable by anyone with the URL. Set `DASHBOARD_PASSWORD` (user `admin`, or `DASHBOARD_USER`). The server refuses to start on a public address without one. Failed logins are rate limited, and `/api/health` is the only open URL.

### Fly.io

```bash
brew install flyctl && fly auth login
# edit fly.toml: set a unique `app` name
fly launch --no-deploy --copy-config          # registers the app, keeps fly.toml
fly volumes create ticketdata --region sin --size 1   # 1 GB disk for the database
fly secrets set DASHBOARD_PASSWORD='choose-a-long-one' \
  NTFY_TOPIC='your-long-random-topic' \
  TELEGRAM_BOT_TOKEN='...' TELEGRAM_CHAT_ID='...'   # whichever alert channels you use
fly deploy
fly status && fly open
```

Run **one** machine only: the database is a single file on one volume, so don't scale it to two. Check **Test Scraper Now** right after deploying, because District might treat a data-centre address differently from your home connection. Logs: `fly logs`.

Railway and Render work with the same `Dockerfile`: mount a volume at `/data` and set `HOST=0.0.0.0`, `DB_PATH=/data/watcher.db` and `DASHBOARD_PASSWORD`. Check each host's pricing for persistent disks.

## Using it

1. Click **+ New rule**.
2. **City**: searchable dropdown of the ~780 cities District covers (popular ones first).
3. **Movie**: searchable dropdown of what's showing in that city, plus other titles on District (upcoming ones too). If a movie isn't listed yet, type its name and choose "Watch for ... when it's listed". It is then matched by name as soon as it appears.
4. **Dates**: add one or more.
5. **Theatres**: searchable multi-select of every cinema in the city, including ones that don't have shows yet, so you can watch before bookings open. Cinemas already listing your movie are grouped first. Choose **Any theatre** (the default) for every cinema in the city.
6. **Screen / format**: multi-select of the formats seen on that movie's shows (IMAX, 4DX, ICE, 2D...) and specific screens such as `AUDI 03` at a given cinema. Before a movie has shows, a common-formats list is offered. Choose **Any format** (the default) to be alerted when the movie opens in any format at all, including ones District names differently from the list. Picks are alternatives: a show matches if it fits any picked format or screen. "2D" means plain 2D, not IMAX 2D.
7. **Showtime window**: Morning / Afternoon / Evening / Night, or custom.
8. Click **Test Scraper Now** to see what District currently lists and what matches. This changes nothing.
9. Click **Start watching**.

When a match appears the rule flips to **Triggered**. The dashboard plays an alarm and shows a desktop notification (after you click **Enable alerts** once, which browsers require for sound), and Telegram/Discord get a message with the movie, theatre, screen, date, showtimes and a booking link. A triggered rule stops polling so you aren't spammed. Click **Re-arm** to watch it again.

The **Activity log** shows every check, its result and any errors.

## Files

```
server/
  index.ts       HTTP server, REST API, SSE stream, static UI
  district.ts    fetch + parse district.in (movie listing, city catalog, showtimes, format features)
  matcher.ts     filters (theatre id, format/screen, time window), rule validation
  scheduler.ts   per-rule timers with jitter, evaluate(), state transitions
  notify.ts      Telegram / Discord / ntfy messages
  db.ts          SQLite (node:sqlite) rules + logs
  events.ts      Server-Sent Events hub
  config.ts      reads .env
web/src/         React dashboard (App, RuleForm, alarm)
tests/           node:test unit tests + a saved District page as a fixture
data/            SQLite database (created on first run)
```

## Tests

```bash
npm test
```

The parser tests run against a saved copy of the Dune: Part Three / Bengaluru page, so they don't need the network.

## Limitations

- Parsing depends on District's page JSON. If District changes its markup, checks will log an error instead of silently missing bookings. Update `server/district.ts` if that happens.
- Movies not yet listed on District keep being checked (the rule shows "movie not found yet"), but the name match needs the title to appear in District's `/movies/` listing.
- Specific screens and the formats actually offered are only known once a movie has shows. Before that you pick from a common-formats list, and a format District names differently may never match.
- Dropdown data is cached for a few minutes, so a brand-new cinema or movie can take a little while to show up.
- The city field takes District's city slug (lowercase, spaces become hyphens), e.g. `bengaluru`, `delhi-ncr`, `trivandrum`, `kochi`. Other cities work if District has pages for them; a city with no listings shows "no shows listed yet" in the log.
- Runs only while the server is running on your Mac. Sleeping the Mac pauses checks.
