// The relay. Runs on your own Cloudflare account, serves the app, and passes sealed messages between phones and laptops.
// Each laptop has a room. Messages to and from the laptop start with 4 bytes that say which phone they belong to.
// A phone can also wait in a room, to hear when the laptop comes online, and when it rings the phone ("ring <call id>",
// "ring-end <call id>"), so the Android app can ring even while the phone keeps the page asleep. Waiting phones learn nothing else.
//
// Which laptops may connect is kept here, in the relay's own storage, not in its code: sending the relay again never
// changes it. Each laptop's key opens only its own room. A laptop with a key the relay doesn't know is asked to wait,
// and shows on the phone, where you approve it through a laptop that's already connected. The key of the laptop that
// sent the relay (KEY_HASH) may take a room nobody has yet, which is how the first laptop, and laptops from before
// this list existed, get on.
import { DurableObject } from 'cloudflare:workers';

const MAX_PHONES = 20;
const MAX_FROM_PHONE = 512 * 1024;
const MAX_WAITING = 40;
const MAX_ASKING = 20; // laptops waiting to be approved
const ASKING_FOR = 24 * 3600_000;
const LIST = 'LAPTOPS'; // the storage that keeps the list; never a room, since rooms have 4 characters

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const keyHash = async (req) => {
  const key = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
  return key.length >= 16 ? hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))) : null;
};
const same = (a, b) => !!a && !!b && a.length === b.length && crypto.subtle.timingSafeEqual(new TextEncoder().encode(a), new TextEncoder().encode(b));
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const list = (env) => env.ROOM.get(env.ROOM.idFromName(LIST));
const ask = async (env, what) => (await list(env).fetch('https://list/', { method: 'POST', body: JSON.stringify(what) })).json();

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/ws/laptops') return laptops(req, env);
    const [, who, room] = url.pathname.match(/^\/ws\/(phone|laptop|wait)\/([A-Z2-9]{4})$/) || [];
    if (!who || req.headers.get('Upgrade') !== 'websocket') return new Response('Not found', { status: 404 });
    if (who === 'laptop') {
      const hash = await keyHash(req);
      if (!hash) return new Response('No key', { status: 403 });
      const sender = same(hash, env.KEY_HASH);
      const name = decodeURIComponent(req.headers.get('X-Laptop-Name') || '').slice(0, 60);
      let said;
      // If the list can't be read, the laptop that sent the relay still gets in, so there's always one to approve with.
      try { said = await ask(env, { do: 'admit', room, hash, name, sender }); } catch { said = { ok: sender }; }
      if (!said.ok) return new Response(said.removed ? 'Removed from this relay' : 'Waiting for approval on your phone', { status: said.removed ? 403 : 423 });
    } else if (req.headers.get('Origin') !== url.origin) return new Response('Not allowed', { status: 403 });
    return env.ROOM.get(env.ROOM.idFromName(room)).fetch(req);
  },
};

// What a connected laptop asks for the phone: the list, and approving, declining or removing a laptop.
async function laptops(req, env) {
  if (req.headers.get('Origin')) return new Response('Not allowed', { status: 403 }); // laptops only, never a web page
  const hash = await keyHash(req);
  if (!hash) return new Response('No key', { status: 403 });
  const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
  const r = await ask(env, { ...body, do: req.method === 'POST' ? String(body.do || '') : 'list', caller: hash, sender: same(hash, env.KEY_HASH) });
  if (r.kick) await env.ROOM.get(env.ROOM.idFromName(r.kick)).fetch('https://room/kick');
  return json(r.error ? { error: r.error } : r, r.status || 200);
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // Waiting phones send "ping" to stay connected. The answer doesn't wake this room, so waiting costs nothing.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }
  tell(text) { for (const ws of this.ctx.getWebSockets('wait')) { try { ws.send(text); } catch { /* gone */ } } }
  laptop() { return this.ctx.getWebSockets('laptop').find((ws) => ws.readyState === 1); }
  phones() { return this.ctx.getWebSockets('phone').filter((ws) => ws.readyState === 1); }

  async fetch(req) {
    const url = new URL(req.url);
    if (url.hostname === 'list') return json(await this.listDo(await req.json()));
    if (url.hostname === 'room') { // this room's laptop was removed
      for (const ws of [...this.ctx.getWebSockets('laptop'), ...this.ctx.getWebSockets('phone')]) ws.close(4003, 'removed');
      this.tell('offline');
      return new Response('ok');
    }
    const path = url.pathname;
    if (path.startsWith('/ws/wait/')) {
      if (this.ctx.getWebSockets('wait').length >= MAX_WAITING) return new Response('Too many phones', { status: 503 });
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, ['wait']);
      server.serializeAttachment({ id: null, wait: true });
      server.send(this.laptop() ? 'online' : 'offline');
      const ring = await this.ctx.storage.get('ring'); // a phone that connects while a call rings still hears it
      if (ring && ring.until > Date.now() && this.laptop()) server.send(`ring ${ring.id}`);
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

  // ---------- The list of laptops (only in the LAPTOPS object) ----------
  // laptop:<room> = { hash, name, added }   asking:<hash> = { hash, room, name, first, at }   removed:<hash> = { room, name, at }
  async listDo(m) {
    const s = this.ctx.storage;
    const now = Date.now();
    if (m.do === 'admit') {
      const held = await s.get(`laptop:${m.room}`);
      if (held?.hash === m.hash) {
        if (m.name && m.name !== held.name) await s.put(`laptop:${m.room}`, { ...held, name: m.name });
        return { ok: true };
      }
      if (await s.get(`removed:${m.hash}`)) return { ok: false, removed: true };
      if (m.sender && !held) { await s.put(`laptop:${m.room}`, { hash: m.hash, name: m.name, added: now }); return { ok: true }; }
      const asking = await s.get(`asking:${m.hash}`);
      await s.put(`asking:${m.hash}`, { hash: m.hash, room: m.room, name: m.name || asking?.name || '', first: asking?.first || now, at: now });
      await this.tidy();
      return { ok: false };
    }
    // Everything else is asked by a laptop: one on the list, or the one that sent the relay.
    const laptops = [...(await s.list({ prefix: 'laptop:' })).entries()].map(([k, v]) => ({ room: k.slice(7), ...v }));
    const me = laptops.find((l) => l.hash === m.caller);
    if (!me && !m.sender) return { error: "This laptop isn't on the relay's list.", status: 403 };
    const find = async (hash) => s.get(`asking:${hash}`);
    if (m.do === 'approve') {
      const a = await find(String(m.hash));
      if (!a) return { error: 'That laptop is no longer asking. It asks again within a minute if it still wants to join.', status: 404 };
      const held = laptops.find((l) => l.room === a.room);
      if (held && !m.replace) return { error: 'Another laptop already has this place on the relay.', status: 409 };
      await s.put(`laptop:${a.room}`, { hash: a.hash, name: a.name, added: now });
      await s.delete(`asking:${a.hash}`);
      if (held) return { ...(await this.listed(m.caller)), kick: a.room }; // the old key is out
    } else if (m.do === 'decline') {
      const a = await find(String(m.hash));
      if (a) { await s.delete(`asking:${a.hash}`); await s.put(`removed:${a.hash}`, { room: a.room, name: a.name, at: now }); }
    } else if (m.do === 'allow-asking') { // removed by mistake: it may ask again
      await s.delete(`removed:${String(m.hash)}`);
    } else if (m.do === 'remove') {
      const l = laptops.find((x) => x.room === m.room);
      if (!l) return { error: "That laptop isn't on the relay.", status: 404 };
      if (l.hash === m.caller) return { error: 'A laptop can\'t remove itself. Remove it from another laptop.', status: 409 };
      await s.delete(`laptop:${l.room}`);
      if (!laptops.some((x) => x.room !== l.room && x.hash === l.hash)) await s.put(`removed:${l.hash}`, { room: l.room, name: l.name, at: now }); // a shared older key may still open other rooms
      return { ...(await this.listed(m.caller)), kick: l.room };
    } else if (m.do !== 'list') return { error: 'Unknown request', status: 400 };
    return this.listed(m.caller);
  }
  async listed(caller) {
    const s = this.ctx.storage;
    const laptops = [...(await s.list({ prefix: 'laptop:' })).entries()].map(([k, v]) => ({ room: k.slice(7), name: v.name, added: v.added, check: v.hash.slice(0, 8), you: v.hash === caller }));
    const rooms = new Set(laptops.map((l) => l.room));
    const asking = [...(await s.list({ prefix: 'asking:' })).values()]
      .map((a) => ({ hash: a.hash, room: a.room, name: a.name, at: a.at, first: a.first, check: a.hash.slice(0, 8), taken: rooms.has(a.room) }));
    const removed = [...(await s.list({ prefix: 'removed:' })).entries()].map(([k, v]) => ({ hash: k.slice(8), room: v.room || '', name: v.name || '', at: v.at, check: k.slice(8, 16) }));
    return { laptops, asking, removed };
  }
  async tidy() {
    const s = this.ctx.storage;
    const all = [...(await s.list({ prefix: 'asking:' })).entries()].sort((a, b) => b[1].at - a[1].at);
    const old = all.filter(([, a], i) => i >= MAX_ASKING || Date.now() - a.at > ASKING_FOR).map(([k]) => k);
    if (old.length) await s.delete(old);
  }

  async webSocketMessage(ws, msg) {
    const { id, wait } = ws.deserializeAttachment();
    if (wait) return undefined;
    if (id !== null) {
      if (typeof msg === 'string' || msg.byteLength > MAX_FROM_PHONE) return ws.close(1009, 'not accepted');
      const out = new Uint8Array(4 + msg.byteLength);
      new DataView(out.buffer).setUint32(0, id);
      out.set(new Uint8Array(msg), 4);
      return this.laptop()?.send(out);
    }
    if (typeof msg === 'string') {
      const end = JSON.parse(msg);
      if (typeof end.ring === 'string') { // the laptop rings the phones, or stops
        if (!/^call_[\w-]{1,60}$/.test(end.ring)) return undefined;
        if (end.end) await this.ctx.storage.delete('ring'); else await this.ctx.storage.put('ring', { id: end.ring, until: Date.now() + 65_000 });
        this.tell(`${end.end ? 'ring-end' : 'ring'} ${end.ring}`);
        return undefined;
      }
      // the laptop ends one phone's connection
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
