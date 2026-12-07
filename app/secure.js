// End-to-end encryption between a phone and a laptop, so the relay only sees sealed data. Used by the app and by the laptop.
//
// Every connection makes new keys (ECDH), mixed with a secret both sides already share: the pairing code the first time,
// the phone's own key after that. Whoever doesn't know the secret can't read, change or answer anything.
const text = new TextEncoder();
const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
export const b64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// Slow on purpose: a relay that tried to guess a pairing code would need far longer than the 10 minutes the code works.
export async function codeSecret(code, room) {
  const key = await crypto.subtle.importKey('raw', text.encode(code), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', iterations: 600_000, salt: text.encode(`agent-deck pair ${room}`) }, key, 256));
}
export const tokenSecret = async (token) => new Uint8Array(await crypto.subtle.digest('SHA-256', text.encode(token)));

export async function newKeys() {
  const pair = await crypto.subtle.generateKey(CURVE, false, ['deriveBits']);
  return { private: pair.privateKey, public: b64(await crypto.subtle.exportKey('raw', pair.publicKey)) };
}

// Messages are numbered, so one that is repeated, dropped or moved can't be opened.
export async function openChannel({ keys, theirs, secret, room, isPhone }) {
  const other = await crypto.subtle.importKey('raw', unb64(theirs), CURVE, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: other }, keys.private, 256);
  const base = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const names = isPhone ? [keys.public, theirs] : [theirs, keys.public];
  const derive = (way, use) => crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: secret, info: text.encode(`agent-deck 1 ${room} ${names.join(' ')} ${way}`) },
    base, { name: 'AES-GCM', length: 256 }, false, [use]);
  const send = await derive(isPhone ? 'to laptop' : 'to phone', 'encrypt');
  const receive = await derive(isPhone ? 'to phone' : 'to laptop', 'decrypt');
  const nonce = (n) => { const iv = new Uint8Array(12); new DataView(iv.buffer).setBigUint64(4, BigInt(n)); return iv; };
  let sent = 0, got = 0;
  return {
    seal: (s) => crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce(sent++) }, send, text.encode(s)),
    open: async (data) => new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce(got++) }, receive, data)),
  };
}

// Behaves like a WebSocket to the laptop. `me` is { code } while pairing, or { id, token } afterwards.
export class SealedSocket {
  constructor(url, me) {
    this.readyState = 0;
    this.room = url.slice(-4);
    const ws = (this.ws = new WebSocket(url));
    ws.binaryType = 'arraybuffer';
    this.work = (async () => {
      this.keys = await newKeys();
      this.secret = await (me.token ? tokenSecret(me.token) : codeSecret(me.code, this.room));
    })();
    // A laptop that fell asleep can look connected for a while, so don't wait for it forever.
    const slow = setTimeout(() => this.close(), 12_000);
    ws.onopen = () => this.next(async () => ws.send(text.encode(JSON.stringify({ id: me.id, key: this.keys.public }))));
    ws.onmessage = (e) => this.next(async () => {
      if (this.channel) {
        for (const line of (await this.channel.open(e.data)).split('\n')) this.onmessage?.({ data: line });
        return;
      }
      const { key } = JSON.parse(new TextDecoder().decode(e.data));
      this.channel = await openChannel({ keys: this.keys, theirs: key, secret: this.secret, room: this.room, isPhone: true });
      clearTimeout(slow);
      this.readyState = 1;
      this.onopen?.();
    });
    ws.onclose = (e) => {
      clearTimeout(slow);
      const opened = this.readyState === 1;
      this.readyState = 3;
      if (!opened) this.onerror?.(e);
      this.onclose?.(e);
    };
  }
  // One thing at a time, in order.
  next(job) { this.work = this.work.then(job).catch(() => this.close()); }
  send(s) { this.next(async () => this.ws.send(await this.channel.seal(s))); }
  close() { this.ws.close(); }
}
