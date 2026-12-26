import crypto from 'node:crypto';

const COMPACT = { v: 'via', f: 'from', t: 'to', i: 'call-id', m: 'contact', l: 'content-length', c: 'content-type' };
export const token = (n = 8) => crypto.randomBytes(n).toString('hex');
export const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

// Split "a, b" header values without breaking quoted strings or <uris>.
export function splitList(v) {
  const out = []; let cur = '', q = false, a = 0;
  for (const ch of v) {
    if (ch === '"') q = !q;
    else if (!q && ch === '<') a++;
    else if (!q && ch === '>') a--;
    if (ch === ',' && !q && a === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function parse(buf) {
  const text = buf.toString('utf8');
  const split = text.indexOf('\r\n\r\n');
  if (split < 0) return null;
  const lines = text.slice(0, split).replace(/\r\n[ \t]+/g, ' ').split('\r\n');
  const first = lines.shift();
  const msg = { headers: {}, body: text.slice(split + 4) };
  let m;
  if ((m = first.match(/^SIP\/2\.0 (\d{3}) ?(.*)$/))) { msg.status = Number(m[1]); msg.reason = m[2]; }
  else if ((m = first.match(/^([A-Z]+) (\S+) SIP\/2\.0$/))) { msg.method = m[1]; msg.uri = m[2]; }
  else return null;
  for (const line of lines) {
    const i = line.indexOf(':');
    if (i < 0) continue;
    let name = line.slice(0, i).trim().toLowerCase();
    name = COMPACT[name] || name;
    const value = line.slice(i + 1).trim();
    const values = ['via', 'record-route', 'route'].includes(name) ? splitList(value) : [value];
    (msg.headers[name] ||= []).push(...values);
  }
  return msg;
}

export const header = (msg, name) => msg.headers[name]?.[0] || '';
export const tagOf = (v) => v.match(/;\s*tag=([^;>\s]+)/)?.[1] || '';
export const uriOf = (v) => v.match(/<([^>]+)>/)?.[1] || v.split(';')[0].trim();
export const userOf = (v) => decodeURIComponent(uriOf(v).match(/^(?:sips?|tel):([^@;]+)/)?.[1] || '');

export function build(startLine, headers, body = '') {
  const lines = [startLine];
  for (const [k, v] of headers) if (v !== undefined && v !== '') lines.push(`${k}: ${v}`);
  lines.push(`Content-Length: ${Buffer.byteLength(body)}`);
  return lines.join('\r\n') + '\r\n\r\n' + body;
}

const ncSeen = new Map(); // nonce -> how many times used (servers reject a repeated nonce-count)
export function digestAuth(challenge, { user, password, method, uri }) {
  const p = {};
  for (const m of challenge.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]+))/g)) p[m[1].toLowerCase()] = m[2] ?? m[3];
  const algorithm = (p.algorithm || 'MD5').toUpperCase();
  if (algorithm !== 'MD5' && algorithm !== 'MD5-SESS') throw new Error(`Unsupported SIP auth algorithm ${algorithm}`);
  const cnonce = token(8), count = (ncSeen.get(p.nonce) || 0) + 1, nc = count.toString(16).padStart(8, '0');
  ncSeen.set(p.nonce, count);
  if (ncSeen.size > 200) ncSeen.delete(ncSeen.keys().next().value);
  let ha1 = md5(`${user}:${p.realm}:${password}`);
  if (algorithm === 'MD5-SESS') ha1 = md5(`${ha1}:${p.nonce}:${cnonce}`);
  const ha2 = md5(`${method}:${uri}`);
  const qop = p.qop?.split(',').map((s) => s.trim()).includes('auth') ? 'auth' : '';
  const response = qop ? md5(`${ha1}:${p.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${p.nonce}:${ha2}`);
  let out = `Digest username="${user}", realm="${p.realm}", nonce="${p.nonce}", uri="${uri}", response="${response}", algorithm=${algorithm}`;
  if (qop) out += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  if (p.opaque) out += `, opaque="${p.opaque}"`;
  return out;
}

export function buildSdp(ip, port, codecs) {
  const names = { 0: 'PCMU/8000', 8: 'PCMA/8000', 101: 'telephone-event/8000' };
  const id = Date.now();
  return ['v=0', `o=agentcall ${id} ${id} IN IP4 ${ip}`, 's=AgentCall', `c=IN IP4 ${ip}`, 't=0 0',
    `m=audio ${port} RTP/AVP ${codecs.join(' ')}`,
    ...codecs.map((c) => `a=rtpmap:${c} ${names[c]}`),
    ...(codecs.includes(101) ? ['a=fmtp:101 0-16'] : []),
    'a=ptime:20', 'a=sendrecv', ''].join('\r\n');
}

export function parseSdp(sdp) {
  let ip = '', port = 0, codecs = [], inAudio = false, seenMedia = false;
  for (const line of sdp.split(/\r?\n/)) {
    if (line.startsWith('m=')) {
      seenMedia = true;
      const m = line.match(/^m=audio (\d+) RTP\/AVP (.+)$/);
      inAudio = !!m && !port;
      if (inAudio) { port = Number(m[1]); codecs = m[2].trim().split(/\s+/).map(Number); }
    } else if (line.startsWith('c=IN IP4 ') && (!seenMedia || inAudio)) ip = line.slice(9).trim().split('/')[0];
  }
  const codec = codecs.find((c) => c === 0 || c === 8);
  return ip && port && codec !== undefined ? { ip, port, codec, dtmf: codecs.includes(101) } : null;
}

// Keep SIP traces safe to paste into a chat: hide digest responses.
export const redact = (text) => text.replace(/(response=")[^"]*(")/gi, '$1***$2');
