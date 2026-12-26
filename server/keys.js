// API key pool: picks a healthy key and rotates when one fails.
import { data, save, uid } from './store.js';

// Gemini daily quotas reset at midnight Pacific time.
export function nextPacificMidnight(now = Date.now()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  const elapsed = (Number(p.hour) % 24) * 3600 + Number(p.minute) * 60 + Number(p.second);
  return now + (86400 - elapsed) * 1000 + 60_000;
}

export function classify(reason = '', code = 0) {
  const r = String(reason).toLowerCase();
  if (/api.?key not valid|api_key_invalid|api key expired|permission.?denied|unauthenticated|reported as leaked/.test(r) || code === 401 || code === 403) return 'invalid';
  if (/per ?day|perday|daily/.test(r)) return 'daily';
  if (/quota|resource.?exhausted|rate.?limit|too many|billing/.test(r) || code === 429) return 'limited';
  if (/not found|not supported|invalid (json|argument|value)|unknown name|not implemented/.test(r) || code === 1007 || code === 404) return 'config';
  return 'transient';
}

export const listKeys = () => data().keys;

export function addKey(label, key) {
  key = String(key || '').trim();
  if (key.length < 10) throw new Error('That does not look like an API key.');
  if (data().keys.some((k) => k.key === key)) throw new Error('This key is already added.');
  const rec = { id: uid(), label: String(label || '').trim() || `Key ${data().keys.length + 1}`, key, enabled: true, status: 'ok', until: 0, lastError: '', uses: 0, strikes: 0 };
  data().keys.push(rec);
  save();
  return rec;
}

export const publicKey = (k) => ({ ...k, key: undefined, masked: `${k.key.slice(0, 4)}••••${k.key.slice(-4)}`, status: k.until > Date.now() ? k.status : k.status === 'invalid' ? 'invalid' : 'ok' });

export function usableKeys(exclude = new Set()) {
  const now = Date.now();
  return data().keys.filter((k) => k.enabled && k.status !== 'invalid' && k.until <= now && !exclude.has(k.id));
}

// Priority order = list order, so put your preferred key first.
export const pickKey = (exclude) => usableKeys(exclude)[0] || null;

export function markOk(k) {
  k.status = 'ok'; k.until = 0; k.lastError = ''; k.strikes = 0; k.uses += 1;
  save();
}

export function markFail(k, kind, reason) {
  k.lastError = String(reason || kind).slice(0, 300);
  if (kind === 'invalid') { k.status = 'invalid'; k.until = 0; }
  else if (kind === 'daily') { k.status = 'exhausted'; k.until = nextPacificMidnight(); }
  else if (kind === 'limited') {
    k.strikes += 1;
    if (k.strikes >= 3) { k.status = 'exhausted'; k.until = nextPacificMidnight(); }
    else { k.status = 'cooldown'; k.until = Date.now() + 60_000 * k.strikes; }
  } else if (kind === 'transient') { k.status = 'cooldown'; k.until = Date.now() + 15_000; }
  save();
}

export function resetKey(k) { Object.assign(k, { status: 'ok', until: 0, strikes: 0, lastError: '' }); save(); }
