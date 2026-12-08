// The relay's list of laptops: who may connect, who is asking to join, and who was removed.
// The phone sees it through a laptop that's already on the relay, which asks the relay with its own key.
import { useState, useEffect } from '/vendor/hooks.mjs';
import { html, Act, ago } from '/ui.js';
import { laptops } from '/lib.js';

const check = (c = '') => c.toUpperCase().replace(/(.{4})/, '$1 ');
const roomOf = (l) => (/\/ws\/phone\/[A-Z2-9]{4}$/.test(l.url) ? l.url.split('/').pop() : null);
const paired = (room) => [...laptops.values()].find((l) => roomOf(l) === room);

// The list, from the first laptop that can ask for it. Looked at again every 30 seconds while shown.
export function useRelayList(list) {
  const via = list.find((l) => l.state === 'ready' && l.has('laptops') && roomOf(l));
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const load = () => via?.call('relay.laptops').then((d) => { setData(d); setError(''); }, (e) => setError(e.message));
  useEffect(() => {
    if (!via) return undefined;
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [via?.id, via?.state]);
  const act = async (method, params) => { setData(await via.call(method, params)); };
  return { via, data, error, act };
}

// On Home: laptops asking to join. Old laptops that lost their place send no name, so the phone names them by their room.
export function JoinRequests({ relay }) {
  const asking = relay.data?.asking || [];
  return asking.map((a) => {
    const known = paired(a.room);
    const name = known?.name || a.name;
    return html`<section class="request" key=${a.hash}>
      <h3>${known ? `${known.name} wants to connect again` : `${a.name || 'A laptop'} wants to join your relay`}</h3>
      <p class="hint">${known ? "It's paired with this phone, but the relay doesn't know its key, for example after its relay was set up again. " : ''}Check code <b>${check(a.check)}</b>${a.name && known && a.name !== known.name ? `, it calls itself ${a.name}` : ''}. Asked ${ago(a.at) === 'now' ? 'just now' : `${ago(a.at)} ago`}.</p>
      ${a.taken && html`<p class="note bad">${name || 'This laptop'} already has a place on the relay with another key. Approve only if you set this laptop up again; its old key stops working.</p>`}
      ${!known && !a.name && html`<p class="note bad">It didn't say its name, and no laptop paired with this phone has its place. If you don't know it, choose Not mine.</p>`}
      <div class="row"><${Act} class="btn main" run=${() => relay.act('relay.approve', { hash: a.hash, replace: a.taken })}>Approve<//>
        <${Act} run=${() => relay.act('relay.decline', { hash: a.hash })}>Not mine<//></div></section>`;
  });
}

// On the Laptops tab: every laptop on the relay, with Remove, and the removed ones, which can be let back in.
export function RelayLaptops({ relay }) {
  const { via, data, error } = relay;
  if (!via) return null;
  if (error) return html`<section><h2>Your relay</h2><p class="hint">${error}</p></section>`;
  if (!data) return null;
  const nameOf = (x) => paired(x.room)?.name || x.name || `Laptop ${x.room}`;
  return html`<section><h2>Your relay</h2>
    <p class="hint">The laptops that may connect. To add one, run Install.cmd on it, answer y, give it this page's address, then approve it here.</p>
    <ul class="list">${data.laptops.map((x) => html`<li key=${x.room} class="item"><span class="grow"><b>${nameOf(x)}</b>
      <small>${x.you ? `${via.name}, which shows you this list` : `Check code ${check(x.check)}`}</small></span>
      ${!x.you && html`<${Act} class="btn quiet small" run=${() => confirm(`Remove ${nameOf(x)} from the relay? Its phones lose it until you approve it again.`) && relay.act('relay.remove', { room: x.room })}>Remove<//>`}</li>`)}</ul>
    ${data.removed?.length > 0 && html`<h3>Removed</h3><ul class="list">${data.removed.map((x) => html`<li key=${x.hash} class="item"><span class="grow"><b>${nameOf(x)}</b>
      <small>Check code ${check(x.check)}</small></span><${Act} class="btn quiet small" run=${() => relay.act('relay.allow', { hash: x.hash })}>Let it ask again<//></li>`)}</ul>`}</section>`;
}
