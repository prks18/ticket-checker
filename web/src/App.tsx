import { useCallback, useEffect, useRef, useState } from 'react';
import type { LogEntry, Rule, Status } from '../../server/types.ts';
import { api } from './api';
import { alertsEnabled, enableAlerts, notify, startAlarm, stopAlarm } from './alarm';
import { RuleForm } from './RuleForm';

interface ChannelState {
  telegram: boolean;
  discord: boolean;
  ntfy: boolean;
}

type Channel = 'ntfy' | 'discord' | 'telegram';
const CHANNELS: { id: Channel; label: string }[] = [
  { id: 'ntfy', label: '📲 ntfy' },
  { id: 'discord', label: '💬 Discord' },
];

export function App() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [channels, setChannels] = useState<ChannelState | null>(null);
  const [ntfyTopic, setNtfyTopic] = useState('');
  const [editing, setEditing] = useState<Rule | 'new' | null>(null);
  const [alerting, setAlerting] = useState(false);
  const [alertsOn, setAlertsOn] = useState(alertsEnabled());
  const [error, setError] = useState<string | null>(null);
  const rulesRef = useRef<Rule[]>([]);
  rulesRef.current = rules;

  const act = useCallback(async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  async function loadSettings() {
    try {
      const s = await api<{ ntfyTopic: string; discordWebhookSet: boolean; channels: ChannelState }>('/api/settings');
      setNtfyTopic(s.ntfyTopic);
      setChannels(s.channels);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const [saving, setSaving] = useState(false);
  const saveSettings = async () => {
    setSaving(true);
    try {
      const body: Record<string, string> = {};
      if (ntfyTopic.trim() !== '') body.ntfyTopic = ntfyTopic; // empty clears the override → falls back to env
      await api('/api/settings', { method: 'PUT', body });
      setChannels((await api<{ channels: ChannelState }>('/api/settings')).channels);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const [sending, setSending] = useState<Channel | 'all' | null>(null);
  const testAlert = async (channel: Channel | 'all') => {
    setSending(channel);
    try {
      const r = await api<{ results: { channel: Channel; ok: boolean; error?: string }[] }>('/api/test-alert', { method: 'POST', body: channel === 'all' ? {} : { channel } });
      for (const res of r.results) {
        if (!res.ok) console.warn(`test alert → ${res.channel}:`, res.error);
        else console.log(`test alert → ${res.channel}: sent ✓`);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(null);
    }
  };

  useEffect(() => {
    api<Rule[]>('/api/rules').then(setRules).catch((e: Error) => setError(e.message));
    api<LogEntry[]>('/api/logs').then(setLogs).catch(() => {});
    loadSettings();

    const es = new EventSource('/api/events');
    es.addEventListener('rules', (e) => setRules(JSON.parse((e as MessageEvent).data)));
    es.addEventListener('log', (e) => {
      const entry: LogEntry = JSON.parse((e as MessageEvent).data);
      setLogs((prev) => [...prev.slice(-299), entry]);
    });
    es.addEventListener('alert', (e) => {
      const { ruleId, matches } = JSON.parse((e as MessageEvent).data) as { ruleId: number; matches: { cinema: string; timeText: string; format: string; date: string }[] };
      const rule = rulesRef.current.find((r) => r.id === ruleId);
      const title = rule?.movieTitle ?? rule?.movieQuery ?? 'Bookings open';
      const first = matches[0];
      setAlerting(true);
      startAlarm();
      notify(`🎬 ${title} bookings open`, `${matches.length} show(s), e.g. ${first?.date} ${first?.timeText} at ${first?.cinema}`, `rule-${ruleId}`);
    });
    return () => es.close();
  }, []);

  const stopAll = () => {
    stopAlarm();
    setAlerting(false);
  };

  const enable = async () => {
    await enableAlerts();
    setAlertsOn(alertsEnabled());
  };

  const triggeredCount = rules.filter((r) => r.status === 'Triggered').length;

  return (
    <div className="app">
      <header>
        <div>
          <h1>District Watcher</h1>
          <p className="muted">Polls district.in and alerts you when bookings open for your rules.</p>
        </div>
        <div className="row">
          <span className={`pill ${channels?.ntfy ? 'on' : ''}`}>{channels?.ntfy ? '✅ ntfy' : '⚪ ntfy off'}</span>
          {channels && !channels.ntfy && <button className="ghost small" onClick={enable}>Browser alerts</button>}
          {!editing && <button onClick={() => setEditing('new')}>+ New rule</button>}
        </div>
      </header>

      {alerting && (
        <div className="alarm-banner">
          <strong>🔔 Bookings opened!</strong> Check the Triggered rules below.
          <button onClick={stopAll}>Stop alarm</button>
        </div>
      )}
      {triggeredCount > 0 && !alerting && <div className="info">{triggeredCount} rule(s) triggered. Re-arm them when you're done.</div>}
      {error && <div className="error" role="alert">{error} <button className="ghost small" onClick={() => setError(null)}>Dismiss</button></div>}

      {editing && (
        <RuleForm
          initial={editing === 'new' ? undefined : editing}
          onCancel={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            api<Rule[]>('/api/rules').then(setRules).catch(() => {});
          }}
        />
      )}

      <section className="card">
        <h2>Notifications</h2>
        <div className="grid2">
          <label>
            ntfy topic
            <input
              value={ntfyTopic}
              onChange={(e) => setNtfyTopic(e.target.value)}
              placeholder="e.g. my-district-watcher-x7f3k"
              spellCheck={false}
            />
            <span className="hint">Create a topic in the ntfy app (or just pick any long random name), then save it here so alerts push to your phone.</span>
          </label>
        </div>
        <div className="row settings-actions">
          <button onClick={saveSettings} disabled={saving || !ntfyTopic.trim()}>{saving ? 'Saving…' : 'Save ntfy topic'}</button>
          {CHANNELS.map((c) => (
            <button key={c.id} className="ghost" disabled={!channels?.[c.id] || sending !== null} onClick={() => void testAlert(c.id)}>
              {sending === c.id ? 'Sending…' : `Test ${c.label}`}
            </button>
          ))}
        </div>
        <p className="hint">A Discord webhook can be set in the Railway variables (DISCORD_WEBHOOK_URL); ntfy also works from an NTFY_TOPIC variable.</p>
      </section>

      <section className="rules">
        {rules.length === 0 && <div className="card empty">No watch rules yet. Click <strong>+ New rule</strong> to start.</div>}
        {rules.map((r) => (
          <RuleCard
            key={r.id}
            rule={r}
            onEdit={() => setEditing(r)}
            onAction={(action) =>
              void act(async () => {
                if (action === 'delete') {
                  if (!confirm(`Delete "${r.movieTitle ?? r.movieQuery}"?`)) return;
                  await api(`/api/rules/${r.id}`, { method: 'DELETE' });
                } else {
                  await api(`/api/rules/${r.id}/${action}`, { method: 'POST' });
                }
                if (action === 'rearm') stopAll();
              })
            }
          />
        ))}
      </section>

      <section className="card">
        <h2>Activity log</h2>
        <div className="log">
          {logs.slice().reverse().map((l) => (
            <div key={l.id} className={`log-line ${l.level}`}>
              <span className="muted">{new Date(l.ts).toLocaleTimeString()}</span>
              {l.ruleId && <span className="muted"> #{l.ruleId}</span>} {l.message}
            </div>
          ))}
          {!logs.length && <span className="muted">No activity yet.</span>}
        </div>
      </section>
    </div>
  );
}

function formatSummary(rule: Rule): string {
  const parts = [...rule.formats, ...rule.screens.map((p) => `${p.screen} @ ${p.cinema.split(',')[0]}`)];
  return parts.length ? parts.join(', ') : 'Any format';
}

const STATUS_LABEL: Record<Status, string> = { Watching: 'Watching', Triggered: 'Triggered', Paused: 'Paused' };

function RuleCard({ rule, onEdit, onAction }: { rule: Rule; onEdit: () => void; onAction: (a: 'pause' | 'resume' | 'rearm' | 'test' | 'delete') => void }) {
  const [testing, setTesting] = useState(false);
  const [testOut, setTestOut] = useState<string | null>(null);
  const timeLabel = rule.timeFrom ? `${rule.timeFrom}–${rule.timeTo}` : 'Any time';
  const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString() : '—');

  const testNow = async () => {
    setTesting(true);
    setTestOut(null);
    try {
      const r = await api<{ matchCount: number; perDate: { date: string; parsed: number }[]; notes: string[] }>(`/api/rules/${rule.id}/test`, { method: 'POST' });
      setTestOut(`${r.perDate.map((d) => `${d.date}: ${d.parsed} listed`).join(' · ') || 'No dates'} — ${r.matchCount} match${r.matchCount === 1 ? '' : 'es'}${r.notes.length ? ` (${r.notes.join('; ')})` : ''}`);
    } catch (e) {
      setTestOut(`Error: ${(e as Error).message}`);
    } finally {
      setTesting(false);
    }
  };

  return (
    <article className={`card rule ${rule.status.toLowerCase()}`}>
      <div className="rule-head">
        <div>
          <h3>{rule.movieTitle ?? rule.movieQuery} <span className="muted small">· {rule.city}</span></h3>
          {rule.name && <div className="muted small">{rule.name}</div>}
        </div>
        <span className={`badge ${rule.status.toLowerCase()}`}>{STATUS_LABEL[rule.status]}</span>
      </div>
      <div className="meta">
        <span>📅 {rule.dates.join(', ')}</span>
        <span>🕒 {timeLabel}</span>
        <span>🎞 {formatSummary(rule)}</span>
        <span>🏛 {rule.theatres.length ? rule.theatres.map((t) => t.split(',')[0]).join(', ') : 'Any theatre'}</span>
        <span>⏱ every {rule.intervalMin} min</span>
      </div>
      <div className="muted small">
        Last checked {fmt(rule.lastChecked)} · Next {rule.status === 'Watching' ? fmt(rule.nextCheck) : '—'}
        {rule.lastResult && <> · {rule.lastResult}</>}
      </div>

      {rule.status === 'Triggered' && rule.matches.length > 0 && (
        <ul className="matches">
          {rule.matches.slice(0, 8).map((m) => (
            <li key={m.sessionId}>
              {m.date} {m.timeText} · {m.cinema} · {m.screen} {m.format && `· ${m.format}`} · {m.avail} seats
              {m.bookingUrl && <> · <a href={m.bookingUrl} target="_blank" rel="noreferrer">Book</a></>}
            </li>
          ))}
        </ul>
      )}
      {testOut && <div className="small info-line">{testOut}</div>}

      <div className="actions">
        {rule.status === 'Triggered' && <button onClick={() => onAction('rearm')}>Re-arm</button>}
        {rule.status === 'Watching' && <button className="ghost" onClick={() => onAction('pause')}>Pause</button>}
        {rule.status === 'Paused' && <button onClick={() => onAction('resume')}>Resume</button>}
        <button className="ghost" onClick={testNow} disabled={testing}>{testing ? 'Testing…' : 'Test Scraper Now'}</button>
        <button className="ghost" onClick={onEdit}>Edit</button>
        <span className="spacer" />
        <button className="danger" onClick={() => onAction('delete')}>Delete</button>
      </div>
    </article>
  );
}
