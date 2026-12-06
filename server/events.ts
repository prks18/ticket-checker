import type { ServerResponse } from 'node:http';

// Minimal Server-Sent Events hub: the dashboard subscribes once and gets rule
// updates, log lines and match alerts live.
const clients = new Set<ServerResponse>();

export function addClient(res: ServerResponse) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(': connected\n\n');
  clients.add(res);
  res.on('close', () => clients.delete(res));
}

export function broadcast(event: string, data: unknown) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(payload);
}
