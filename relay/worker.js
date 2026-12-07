// The relay. Runs on your own Cloudflare account, serves the app, and passes sealed messages between phones and laptops.
// Each laptop has a room. Messages to and from the laptop start with 4 bytes that say which phone they belong to.
// A phone can also wait in a room, to hear when the laptop comes online. Waiting phones learn nothing else.
import { DurableObject } from 'cloudflare:workers';

const MAX_PHONES = 20;
const MAX_FROM_PHONE = 512 * 1024;
const MAX_WAITING = 40;

async function isLaptop(req, env) {
  const key = (req.headers.get('Authorization') || '').replace('Bearer ', '');
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));
  const want = new Uint8Array(env.KEY_HASH.match(/../g).map((x) => parseInt(x, 16)));
  return crypto.subtle.timingSafeEqual(sum, want);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const [, who, room] = url.pathname.match(/^\/ws\/(phone|laptop|wait)\/([A-Z2-9]{4})$/) || [];
    if (!who || req.headers.get('Upgrade') !== 'websocket') return new Response('Not found', { status: 404 });
    if (who === 'laptop' && !(await isLaptop(req, env))) return new Response('Wrong join code', { status: 403 });
    if (who !== 'laptop' && req.headers.get('Origin') !== url.origin) return new Response('Not allowed', { status: 403 });
    return env.ROOM.get(env.ROOM.idFromName(room)).fetch(req);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Waiting phones send "ping" to stay connected. The answer doesn't wake this room, so waiting costs nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }
  tell(text) { for (const ws of this.ctx.getWebSockets('wait')) { try { ws.send(text); } catch { /* gone */ } } }
  laptop() { return this.ctx.getWebSockets('laptop').find((ws) => ws.readyState === 1); }
  phones() { return this.ctx.getWebSockets('phone').filter((ws) => ws.readyState === 1); }

  fetch(req) {
    const path = new URL(req.url).pathname;
    if (path.startsWith('/ws/wait/')) {
      if (this.ctx.getWebSockets('wait').length >= MAX_WAITING) return new Response('Too many phones', { status: 503 });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, ['wait']);
      server.serializeAttachment({ id: null, wait: true });
      server.send(this.laptop() ? 'online' : 'offline');
      return new Response(null, { status: 101, webSocket: client });
    }
    const isPhone = path.startsWith('/ws/phone/');
    if (isPhone && !this.laptop()) return new Response('The laptop is offline', { status: 503 });
    if (isPhone && this.phones().length >= MAX_PHONES) return new Response('Too many phones', { status: 503 });
    // A laptop that connects again has new keys, so its phones have to start over too.
    if (!isPhone) for (const ws of [...this.ctx.getWebSockets('laptop'), ...this.ctx.getWebSockets('phone')]) ws.close(4002, 'laptop reconnected');
    const [client, server] = Object.values(new WebSocketPair());
    const id = isPhone ? crypto.getRandomValues(new Uint32Array(1))[0] : null;
    this.ctx.acceptWebSocket(server, isPhone ? ['phone', String(id)] : ['laptop']);
    server.serializeAttachment({ id });
    if (!isPhone) this.tell('online');
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, msg) {
    const { id, wait } = ws.deserializeAttachment();
    if (wait) return undefined;
    if (id !== null) {
      if (typeof msg === 'string' || msg.byteLength > MAX_FROM_PHONE) return ws.close(1009, 'not accepted');
      const out = new Uint8Array(4 + msg.byteLength);
      new DataView(out.buffer).setUint32(0, id);
      out.set(new Uint8Array(msg), 4);
      return this.laptop()?.send(out);
    }
    if (typeof msg === 'string') { // the laptop ends one phone's connection
      const end = JSON.parse(msg);
      for (const p of this.ctx.getWebSockets(String(end.id))) p.close(end.code, 'closed by the laptop');
      return undefined;
    }
    const to = String(new DataView(msg).getUint32(0));
    for (const p of this.ctx.getWebSockets(to)) if (p.readyState === 1) p.send(msg.slice(4));
    return undefined;
  }

  webSocketClose(ws) {
    const { id, wait } = ws.deserializeAttachment();
    try { ws.close(); } catch { /* already closed */ }
    if (wait) return;
    if (id !== null) this.laptop()?.send(JSON.stringify({ gone: id }));
    else if (!this.laptop()) {
      for (const p of this.phones()) p.close(4002, 'laptop offline');
      this.tell('offline');
    }
  }
  webSocketError(ws) { this.webSocketClose(ws); }
}
