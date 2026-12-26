// SIP behaviour test against a small fake IMS-style server (no Asterisk needed): works on Windows, Mac, Linux.
// It plays what BSNL-type networks do: digest auth on INVITE, reliable 183 with early media (PRACK), Record-Route,
// incoming calls from a different server address, UPDATE refresh. Run: node test/sip-ims.mjs
import dgram from 'node:dgram';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import * as sip from '../server/sip/message.js';
import { encode } from '../server/audio.js';
import { fakeGemini } from './fake-gemini.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentcall-ims-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, label, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(100); }
  throw new Error('Timed out: ' + label);
};
const day = new Date(Date.now() + 2 * 86400000);
while (day.getDay() === 0) day.setDate(day.getDate() + 1);
const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
const glog = { connections: [], tools: [], date, endCall: true };
const gemini = await fakeGemini(8796, glog);
const BASE = 'http://localhost:8797';
const api = async (url, method = 'GET', body) => {
  const r = await fetch(BASE + '/api' + url, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
};
const app = spawn('node', ['server/index.js'], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, PORT: '8797', DATA_DIR: path.join(tmp, 'data'), GEMINI_WS_URL: 'ws://127.0.0.1:8796', GEMINI_REST_URL: 'http://127.0.0.1:8796' } });

// ---- fake network ----
const PROXY = { ip: '127.0.0.1', port: 5099 };
const OTHER = { ip: '127.0.0.2', port: 5098 }; // a second server of the provider
const proxy = dgram.createSocket('udp4');
const other = dgram.createSocket('udp4');
const rtp = dgram.createSocket('udp4');
await Promise.all([new Promise((r) => proxy.bind(PROXY.port, PROXY.ip, r)), new Promise((r) => other.bind(OTHER.port, OTHER.ip, r)), new Promise((r) => rtp.bind(6000, '127.0.0.1', r))]);
const seen = { methods: [], prack: null, ack: null, bye: null, rtpFromClient: 0, regs: 0, invites: 0 };
let client = null; // where the app listens for SIP
let clientRtp = null;
const respond = (sock, to, req, status, reason, extra = [], body = '') => {
  const tag = sip.tagOf(sip.header(req, 'to')) ? '' : (status > 100 ? ';tag=srv' + status : '');
  const headers = [...req.headers.via.map((v) => ['Via', v + (status > 0 ? '' : '')]), ['From', sip.header(req, 'from')], ['To', sip.header(req, 'to') + tag],
    ['Call-ID', sip.header(req, 'call-id')], ['CSeq', sip.header(req, 'cseq')], ...extra, ...(body ? [['Content-Type', 'application/sdp']] : [])];
  sock.send(sip.build(`SIP/2.0 ${status} ${reason}`, headers, body), to.port, to.ip);
};
const sdp = (port) => ['v=0', 'o=ims 1 1 IN IP4 127.0.0.1', 's=-', 'c=IN IP4 127.0.0.1', 't=0 0', `m=audio ${port} RTP/AVP 8 101`, 'a=rtpmap:8 PCMA/8000', 'a=rtpmap:101 telephone-event/8000', 'a=ptime:20', ''].join('\r\n');
const tone = (n = 160) => { const pcm = new Int16Array(n); for (let i = 0; i < n; i++) pcm[i] = Math.round(9000 * Math.sin(i / 3)); return encode(pcm, 8); };
let seq = 0;
const sendRtp = (count) => new Promise(async (res) => {
  for (let i = 0; i < count && clientRtp; i++) {
    const h = Buffer.alloc(12); h[0] = 0x80; h[1] = 8; h.writeUInt16BE(seq++ & 0xffff, 2); h.writeUInt32BE(seq * 160, 4); h.writeUInt32BE(77, 8);
    rtp.send(Buffer.concat([h, tone()]), clientRtp.port, clientRtp.ip);
    await sleep(20);
  }
  res();
});
rtp.on('message', (m, from) => { clientRtp = { ip: from.address, port: from.port }; if (m[1] === 8) seen.rtpFromClient++; });

let inv = null; // outbound INVITE state
proxy.on('message', async (buf, from) => {
  const m = sip.parse(buf);
  if (!m) return;
  client = { ip: from.address, port: from.port };
  if (!m.method) { if (m.status === 200 && /INVITE/.test(sip.header(m, 'cseq'))) seen.inbound200 = m; return; }
  seen.methods.push(m.method);
  if (m.method === 'REGISTER') {
    seen.regs++;
    if (!m.headers.authorization) return respond(proxy, from, m, 401, 'Unauthorized', [['WWW-Authenticate', 'Digest realm="ims.example", nonce="regnonce", algorithm=MD5, qop="auth"']]);
    const contact = sip.header(m, 'contact');
    return respond(proxy, from, m, 200, 'OK', [['Contact', `${contact};expires=60`], ['Expires', 60]]);
  }
  if (m.method === 'INVITE') {
    seen.invites++;
    if (!m.headers['proxy-authorization']) return respond(proxy, from, m, 407, 'Proxy Authentication Required', [['Proxy-Authenticate', 'Digest realm="ims.example", nonce="invnonce", algorithm=MD5, qop="auth"']]);
    assert.match(sip.header(m, 'supported'), /100rel/);
    inv = { m, from };
    respond(proxy, from, m, 100, 'Trying');
    sock183(m, from);
    return;
  }
  if (m.method === 'ACK') { if (inv && !inv.acked && sip.tagOf(sip.header(m, 'to')) && inv.answered) { inv.acked = true; seen.ack = m; } return; }
  if (m.method === 'PRACK') {
    seen.prack = m;
    respond(proxy, from, m, 200, 'OK');
    await sleep(300);
    inv.answered = true;
    respond(proxy, inv.from, inv.m, 200, 'OK', [['Record-Route', '<sip:127.0.0.1:5099;lr>'], ['Contact', '<sip:+919876543210@127.0.0.1:5099>']], sdp(6000));
    sendRtp(150);
    return;
  }
  if (m.method === 'BYE') { seen.bye = m; return respond(proxy, from, m, 200, 'OK'); }
});
function sock183(m, from) {
  // Reliable provisional response with early media (ringback tone). Must not reach the agent.
  respond(proxy, from, m, 183, 'Session Progress', [['Require', '100rel'], ['RSeq', 1], ['Record-Route', '<sip:127.0.0.1:5099;lr>'], ['Contact', '<sip:+919876543210@127.0.0.1:5099>']], sdp(6000));
  seen.early = true;
  (async () => { for (let i = 0; i < 40 && !inv.answered; i++) { await sleep(20); if (clientRtp) { const h = Buffer.alloc(12); h[0] = 0x80; h[1] = 8; h.writeUInt16BE(seq++ & 0xffff, 2); h.writeUInt32BE(seq * 160, 4); h.writeUInt32BE(77, 8); rtp.send(Buffer.concat([h, tone()]), clientRtp.port, clientRtp.ip); } } })();
}

let code = 0;
const pass = (s) => console.log('PASS', s);
try {
  await until(() => api('/state'), 'app start');
  await api('/keys', 'POST', { label: 'good', key: 'AIza-GOOD-1111111111' });
  // BSNL-style: unresolvable domain, everything through the proxy, 60 s refresh.
  await api('/sip', 'PUT', { server: 'ims.example.invalid', domain: 'ims.example.invalid', proxy: '127.0.0.1:5099', port: '', refresh: '60', localPort: '5081', username: '1001', password: 'secret123' });
  await until(async () => (await api('/state')).sipStatus.state === 'registered', 'register');
  pass('registered through the proxy');

  // ---- outgoing call ----
  glog.loud = 0;
  await api('/call', 'POST', { number: '9444012345' });
  await until(() => seen.prack, 'PRACK', 8000);
  assert.match(sip.header(seen.prack, 'rack'), /^1 \d+ INVITE$/);
  assert.ok(seen.prack.headers['proxy-authorization'], 'PRACK should carry credentials');
  assert.match(seen.prack.headers['proxy-authorization'][0], /nc=00000002/);
  assert.deepEqual(seen.prack.headers.route, ['<sip:127.0.0.1:5099;lr>']);
  pass('reliable 183 is acknowledged with PRACK (RAck, auth, Route)');
  assert.equal(glog.loud, 0, 'ringback / early media must not be sent to the agent');
  pass('early media (ringback) is not fed to the agent');
  await until(async () => (await api('/state')).call?.status === 'in-call', 'answered');
  await until(() => seen.ack, 'ACK');
  assert.deepEqual(seen.ack.headers.route, ['<sip:127.0.0.1:5099;lr>']);
  assert.match(seen.ack.uri, /^sip:\+919876543210@127\.0\.0\.1:5099$/);
  pass('ACK follows Record-Route to the remote contact');
  await until(() => seen.rtpFromClient > 20, 'agent audio to phone');
  pass('agent audio is sent to the phone');
  await until(() => glog.loud > 8000, 'phone audio to agent');
  pass('phone audio reaches the agent after answer');
  const done = await until(async () => { const s = await api('/state'); return !s.call && s.calls[0] && s.calls[0].answered && s; }, 'agent ends call', 30000);
  assert.equal(done.calls[0].endReason, 'Agent ended the call');
  await until(() => seen.bye, 'BYE');
  assert.deepEqual(seen.bye.headers.route, ['<sip:127.0.0.1:5099;lr>']);
  pass('agent ended the call and BYE went through the route set');

  // ---- incoming call from a second provider server ----
  glog.endCall = false; glog.loud = 0;
  const inviteBranch = 'z9hG4bKin1';
  const invite = sip.build('INVITE sip:1001@127.0.0.1:5081 SIP/2.0', [
    ['Via', `SIP/2.0/UDP ${OTHER.ip}:${OTHER.port};branch=${inviteBranch}`], ['Max-Forwards', 69], ['Record-Route', `<sip:${OTHER.ip}:${OTHER.port};lr>`],
    ['From', '<sip:+919000011111@ims.example>;tag=caller1'], ['To', '<sip:1001@ims.example>'], ['Call-ID', 'incoming-1@ims'], ['CSeq', '1 INVITE'],
    ['Contact', `<sip:+919000011111@${OTHER.ip}:${OTHER.port}>`], ['Supported', 'timer, 100rel'], ['Content-Type', 'application/sdp']], sdp(6000));
  const replies = [];
  other.on('message', (b) => { const r = sip.parse(b); if (r) replies.push(r); if (r?.method === 'BYE') seen.inboundBye = r; });
  other.send(invite, client.port, '127.0.0.1');
  await until(() => replies.some((r) => r.status === 180), 'ringing from a second server', 5000);
  pass('INVITE from another provider address is accepted, replies go back to that address');
  const ok = await until(() => replies.find((r) => r.status === 200), 'auto answer', 12000);
  assert.ok(sip.tagOf(sip.header(ok, 'to')));
  assert.match(ok.body, /m=audio \d+ RTP\/AVP 8/);
  assert.ok(ok.headers['record-route']?.length, '200 OK must echo Record-Route');
  other.send(sip.build(`ACK ${sip.uriOf(sip.header(ok, 'contact'))} SIP/2.0`, [['Via', `SIP/2.0/UDP ${OTHER.ip}:${OTHER.port};branch=z9hG4bKack1`], ['From', '<sip:+919000011111@ims.example>;tag=caller1'], ['To', sip.header(ok, 'to')], ['Call-ID', 'incoming-1@ims'], ['CSeq', '1 ACK']]), client.port, '127.0.0.1');
  await until(async () => (await api('/state')).call?.status === 'in-call', 'in call');
  pass('incoming call auto-answered');
  const mediaPort = Number(ok.body.match(/m=audio (\d+)/)[1]);
  clientRtp = { ip: '127.0.0.1', port: mediaPort };
  sendRtp(150);
  await until(() => glog.loud > 8000, 'incoming audio to agent');
  pass('incoming two-way audio');
  // UPDATE (session refresh) must be answered, otherwise the network drops the call
  other.send(sip.build(`UPDATE ${sip.uriOf(sip.header(ok, 'contact'))} SIP/2.0`, [['Via', `SIP/2.0/UDP ${OTHER.ip}:${OTHER.port};branch=z9hG4bKupd1`], ['From', '<sip:+919000011111@ims.example>;tag=caller1'], ['To', sip.header(ok, 'to')], ['Call-ID', 'incoming-1@ims'], ['CSeq', '2 UPDATE'], ['Session-Expires', '1800;refresher=uac']]), client.port, '127.0.0.1');
  await until(() => replies.some((r) => r.status === 200 && /UPDATE/.test(sip.header(r, 'cseq'))), 'UPDATE answered', 3000);
  pass('UPDATE session refresh is answered');
  other.send(sip.build(`BYE ${sip.uriOf(sip.header(ok, 'contact'))} SIP/2.0`, [['Via', `SIP/2.0/UDP ${OTHER.ip}:${OTHER.port};branch=z9hG4bKbye1`], ['From', '<sip:+919000011111@ims.example>;tag=caller1'], ['To', sip.header(ok, 'to')], ['Call-ID', 'incoming-1@ims'], ['CSeq', '3 BYE']]), client.port, '127.0.0.1');
  await until(async () => { const s = await api('/state'); return !s.call && s.calls[0].direction === 'inbound'; }, 'remote hangup');
  pass('remote hangup ends the call');

  const trace = (await api('/sip/trace')).trace;
  assert.match(trace, /PRACK sip:/);
  assert.ok(!/response="[0-9a-f]{32}"/.test(trace), 'digest responses must be redacted from the log');
  pass('line log is available and redacted');
} catch (e) {
  code = 1;
  console.error('FAIL', e);
  try { console.error((await api('/sip/trace')).trace.split('\n').slice(-60).join('\n')); } catch { /* app gone */ }
}
app.kill();
gemini.close();
for (const s of [proxy, other, rtp]) s.close();
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(code);
