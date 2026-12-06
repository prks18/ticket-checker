// Browser alerting: a looping beep (Web Audio) and desktop notifications.
// Browsers block audio until the user interacts with the page, so the dashboard
// has an "Enable alerts" button that calls enableAlerts().
let ctx: AudioContext | null = null;
let timer: number | null = null;

export function enableAlerts(): Promise<NotificationPermission | 'unsupported'> {
  if (!ctx) ctx = new AudioContext();
  void ctx.resume();
  if (!('Notification' in window)) return Promise.resolve('unsupported');
  return Notification.requestPermission();
}

export function alertsEnabled(): boolean {
  return ctx !== null && ctx.state === 'running';
}

function beep() {
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'square';
  osc.frequency.value = 880;
  osc.connect(gain);
  gain.connect(ctx.destination);
  const t = ctx.currentTime;
  gain.gain.setValueAtTime(0.25, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
  osc.start(t);
  osc.stop(t + 0.4);
}

export function startAlarm() {
  if (!ctx || timer !== null) return;
  beep();
  timer = window.setInterval(beep, 900);
}

export function stopAlarm() {
  if (timer !== null) window.clearInterval(timer);
  timer = null;
}

export function notify(title: string, body: string, tag: string) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const n = new Notification(title, { body, tag, requireInteraction: true });
  n.onclick = () => {
    window.focus();
    n.close();
  };
}
