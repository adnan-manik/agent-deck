// Who may connect: one-time pairing codes, a key per phone, and a PIN that this laptop checks.
import crypto from 'node:crypto';
import { config, saveConfig, readJson, writeJson, newId, audit } from './store.js';

const PAIR_MINUTES = 10;
const PAIR_TRIES = 5;
const PIN_TRIES = 5; // wrong PINs before a 5 minute wait
const PIN_REVOKE = 10; // wrong PINs in a row before the phone has to pair again
export const UNLOCK_MS = Number(process.env.AGENT_DECK_UNLOCK_MS || 15 * 60_000);

const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class AuthError extends Error {
  constructor(message, code = 'denied') { super(message); this.code = code; }
}

export function setPin(pin) {
  if (!/^\d{6,12}$/.test(pin)) throw new Error('The PIN must be 6 to 12 digits.');
  const salt = crypto.randomBytes(16).toString('hex');
  // A new PIN also ends fingerprint unlock on every phone: each has to turn it on again with the new PIN.
  saveConfig({ pin: { salt, hash: crypto.scryptSync(pin, salt, 32).toString('hex') }, phones: (config().phones || []).map(({ bio, ...p }) => p) });
}

// Fingerprint unlock: the phone keeps a random key behind its fingerprint lock and sends it instead of the PIN.
// This laptop keeps only its hash, and wrong keys count like wrong PINs.
export function bioEnable(id) {
  const key = crypto.randomBytes(32).toString('base64url');
  updatePhone(id, { bio: hash(key) });
  audit('fingerprint unlock on', config().phones.find((p) => p.id === id)?.name || '');
  return key;
}
export const bioDisable = (id) => updatePhone(id, { bio: undefined });

const LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
export const newCode = (length) => Array.from({ length }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');

// The code is written by the command line and used up by the service, so it lives in a file.
export function newPairCode() {
  if (!config().pin) throw new Error('Set a PIN first.');
  const code = newCode(8);
  const room = config().relay?.room;
  // The same steps as codeSecret() in app/secure.js.
  const secret = room && crypto.pbkdf2Sync(code, `agent-deck pair ${room}`, 600_000, 32, 'sha256').toString('hex');
  writeJson('pairing.json', { hash: hash(code), secret, until: Date.now() + PAIR_MINUTES * 60_000, tries: 0 });
  return code;
}
function activeCode() {
  const p = readJson('pairing.json', null);
  return p?.hash && p.until > Date.now() && p.tries < PAIR_TRIES ? p : null;
}
function pairingRefused(p, who) {
  writeJson('pairing.json', { ...p, tries: p.tries + 1 });
  audit('pairing refused', who || '');
}

export function pair(code, name) {
  const p = activeCode();
  if (!p) throw new AuthError('There is no active pairing code. Run "agent-deck pair" on the laptop to get a new one.');
  const given = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!same(hash(given), p.hash)) {
    pairingRefused(p, 'this laptop');
    throw new AuthError('That code is not right. Check it on the laptop and try again.');
  }
  writeJson('pairing.json', {});
  const token = crypto.randomBytes(32).toString('base64url');
  const phone = { id: newId(), name: String(name || 'Phone').slice(0, 40), hash: hash(token), added: Date.now(), fails: 0 };
  saveConfig({ phones: [...config().phones, phone] });
  audit('phone paired', phone.name);
  return { token, phone };
}

// What a phone on the relay has to know before this laptop says anything to it.
export function pairingSecret() {
  const secret = activeCode()?.secret;
  return secret ? Buffer.from(secret, 'hex') : null;
}
export function pairingFailed() {
  const p = activeCode();
  if (p) pairingRefused(p, 'relay');
}
export function phoneSecret(id) {
  const phone = config().phones.find((p) => p.id === id);
  return phone ? Buffer.from(phone.hash, 'hex') : null;
}

// Phones paired through Tailscale, which older versions used, can't reach this laptop any more.
// Forgetting them also stops the notifications their browser kept showing under the Tailscale address.
export function forgetTailscalePhones() {
  const { phones } = config();
  const keep = phones.filter((p) => !p.login);
  if (keep.length === phones.length) return 0;
  saveConfig({ phones: keep });
  audit('removed phones paired through Tailscale', String(phones.length - keep.length));
  return phones.length - keep.length;
}

export function findPhone(token) {
  const h = hash(String(token || ''));
  const phone = config().phones.find((p) => same(p.hash, h) && !p.login);
  if (!phone) {
    throw new AuthError('This phone is not paired with this laptop any more.', 'unpaired');
  }
  return phone;
}

export function revoke(id) {
  const phone = config().phones.find((p) => p.id === id);
  saveConfig({ phones: config().phones.filter((p) => p.id !== id) });
  unlocked.delete(id);
  if (phone) audit('phone removed', phone.name);
}
export function updatePhone(id, change) {
  saveConfig({ phones: config().phones.map((p) => (p.id === id ? { ...p, ...change } : p)) });
}

const unlocked = new Map(); // phone id -> time it locks again
export const isUnlocked = (id) => (unlocked.get(id) || 0) > Date.now() && config().phones.some((p) => p.id === id);
export const touch = (id) => { if (isUnlocked(id)) unlocked.set(id, Date.now() + UNLOCK_MS); };
export const lock = (id) => unlocked.delete(id);

export function unlock(id, pin, bio) {
  const phone = config().phones.find((p) => p.id === id);
  if (!phone) throw new AuthError('This phone is not paired with this laptop any more.', 'unpaired');
  if (phone.waitUntil > Date.now()) {
    throw new AuthError(`Too many wrong PINs. Try again in ${Math.ceil((phone.waitUntil - Date.now()) / 60_000)} min.`, 'wait');
  }
  const { salt, hash: want } = config().pin;
  const right = bio ? !!phone.bio && same(hash(String(bio)), phone.bio) : same(crypto.scryptSync(String(pin || ''), salt, 32).toString('hex'), want);
  if (!right) {
    if (bio && !phone.bio) throw new AuthError('Fingerprint unlock is off for this laptop. Enter your PIN.', 'nobio');
    const fails = (phone.fails || 0) + 1;
    audit(bio ? 'wrong fingerprint key' : 'wrong PIN', phone.name);
    if (fails >= PIN_REVOKE) {
      revoke(id);
      throw new AuthError('Too many wrong PINs. This phone was removed and has to be paired again.', 'unpaired');
    }
    updatePhone(id, { fails, waitUntil: fails % PIN_TRIES === 0 ? Date.now() + 5 * 60_000 : 0 });
    throw new AuthError('That PIN is not right.', 'pin');
  }
  if (phone.fails) updatePhone(id, { fails: 0, waitUntil: 0 });
  unlocked.set(id, Date.now() + UNLOCK_MS);
}
