// The laptop's side of the relay: one outgoing connection that carries every phone, each with its own encryption.
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import WebSocket from 'ws';
import { newKeys, openChannel } from '../app/secure.js';
import { config } from './store.js';
import { phoneSecret, pairingSecret, pairingFailed } from './auth.js';

const BATCH_MS = 25; // terminal output comes in many small pieces, so send them together

// One phone. The service uses it like any other WebSocket.
class RelayedPhone extends EventEmitter {
  constructor(id, link, room, accept) {
    super();
    Object.assign(this, { id, link, room, accept, readyState: 1, lines: [], work: Promise.resolve() });
    this.slow = setTimeout(() => this.close(4000), 15_000);
  }
  next(job) { this.work = this.work.then(job).catch(() => this.close(4003)); }
  raw(data) {
    if (this.link.readyState !== 1) return;
    const head = Buffer.alloc(4);
    head.writeUInt32BE(this.id);
    this.link.send(Buffer.concat([head, Buffer.from(data)]));
  }
  receive(data) {
    this.next(async () => {
      if (this.readyState !== 1) return;
      if (!this.channel) {
        const hello = JSON.parse(data);
        this.pairing = !hello.id;
        const secret = this.pairing ? pairingSecret() : phoneSecret(hello.id);
        if (!secret) return this.close(this.pairing ? 4003 : 4001);
        const keys = await newKeys();
        this.channel = await openChannel({ keys, theirs: hello.key, secret, room: this.room, isPhone: false });
        return this.raw(JSON.stringify({ key: keys.public }));
      }
      let message;
      try { message = await this.channel.open(data); } catch (e) {
        if (this.pairing && !this.proved) pairingFailed();
        throw e;
      }
      if (!this.proved) { // it knows the secret, so the service may start talking to it
        this.proved = true;
        clearTimeout(this.slow);
        this.accept(this);
      }
      this.emit('message', message);
    });
  }
  send(s) {
    this.lines.push(s);
    this.timer ??= setTimeout(() => this.flush(), BATCH_MS);
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    const lines = this.lines.splice(0);
    if (lines.length) this.next(async () => this.raw(await this.channel.seal(lines.join('\n'))));
  }
  close(code = 1000) {
    if (this.readyState !== 1) return;
    this.flush();
    this.next(async () => { if (this.link.readyState === 1) this.link.send(JSON.stringify({ id: this.id, code })); });
    this.gone();
  }
  gone() {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    clearTimeout(this.slow);
    this.emit('close');
  }
  ping() { this.emit('pong'); } // the relay says when a phone leaves
  terminate() { this.close(); }
}

export const WAITING = 'Waiting for approval: open Agent Deck on your phone and approve this laptop.';
export const REFUSED = 'The relay refused this laptop. It was removed from the relay, or its join code has changed.';
// A short code to tell laptops apart when approving one on the phone. The relay shows the same.
export const checkCode = (key) => crypto.createHash('sha256').update(key).digest('hex').slice(0, 8).toUpperCase().replace(/(.{4})/, '$1 ');

// What a laptop on the relay can ask it, for the phone: the list of laptops, approving, declining and removing.
export async function relayLaptops(body) {
  const { url, key } = config().relay || {};
  if (!url) throw new Error("This laptop isn't connected to a relay.");
  const res = await fetch(`${url}/ws/laptops`, {
    method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 404 && !body) throw Object.assign(new Error('Your relay is older and has no list of laptops. Update it first.'), { old: true });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `The relay answered ${res.status}`);
  return data;
}

// Tells the phones waiting in this laptop's room that a call rings, or stopped: the Android app rings from that alone,
// even while the phone keeps the page asleep. Only the call's random id goes out, nothing about who or why.
let current = null;
export function relaySignal(call, end = false) {
  if (current?.readyState === 1) current.send(JSON.stringify(end ? { ring: call, end: true } : { ring: call }));
}

export function connectRelay(accept, report) {
  let tries = 0;
  const first = config().relay?.key;
  (function connect() {
    // Forgotten, or set up again, while running: stop. The service connects again when it restarts.
    if (config().relay?.key !== first) return report(null);
    const { url, key, room } = config().relay;
    const phones = new Map();
    const link = new WebSocket(`${url.replace(/^http/, 'ws')}/ws/laptop/${room}`, {
      headers: { Authorization: `Bearer ${key}`, 'X-Laptop-Name': encodeURIComponent(config().name || '') }, handshakeTimeout: 15_000, maxPayload: 1024 * 1024,
    });
    let alive = true;
    const beat = setInterval(() => {
      if (!alive) return link.terminate();
      alive = false;
      if (link.readyState === 1) link.ping();
    }, 20_000);
    link.on('pong', () => { alive = true; });
    link.on('open', () => { tries = 0; current = link; report('connected'); });
    link.on('error', (e) => report(/423/.test(e.message) ? WAITING : /403/.test(e.message) ? REFUSED : `Can't reach the relay: ${e.message}`));
    link.on('message', (data, binary) => {
      if (!binary) {
        const { gone } = JSON.parse(data);
        phones.get(gone)?.gone();
        phones.delete(gone);
        return;
      }
      const id = data.readUInt32BE(0);
      if (!phones.has(id)) phones.set(id, new RelayedPhone(id, link, room, accept));
      phones.get(id).receive(data.subarray(4));
    });
    link.on('close', () => {
      if (current === link) current = null;
      clearInterval(beat);
      for (const p of phones.values()) p.gone();
      setTimeout(connect, Math.min(30_000, 1000 * 2 ** tries++));
    });
  })();
}
