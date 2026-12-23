// Lightweight server-sent events hub. Every client receives `{ type, ...payload }` messages.

const clients = new Set();
let heartbeat = null;

function ensureHeartbeat() {
  if (heartbeat) return;
  heartbeat = setInterval(() => {
    for (const res of clients) {
      try {
        res.write(': ping\n\n');
      } catch {
        clients.delete(res);
      }
    }
  }, 20000);
  heartbeat.unref?.();
}

export function addSseClient(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');
  clients.add(res);
  ensureHeartbeat();

  const cleanup = () => {
    clients.delete(res);
    if (clients.size === 0 && heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  };
  req.on('close', cleanup);
  req.on('error', cleanup);
  return cleanup;
}

export function broadcast(type, payload = {}) {
  if (clients.size === 0) return;
  const packet = `data: ${JSON.stringify({ type, ...payload })}\n\n`;
  for (const res of clients) {
    try {
      res.write(packet);
    } catch {
      clients.delete(res);
    }
  }
}

export function closeAllSseClients() {
  for (const res of clients) {
    try {
      res.end();
    } catch {
      /* ignore */
    }
  }
  clients.clear();
  if (heartbeat) {
    clearInterval(heartbeat);
    heartbeat = null;
  }
}
