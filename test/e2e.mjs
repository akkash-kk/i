// End-to-end: real Asterisk as the SIP server, fake Gemini. Run: npm test (Linux with asterisk installed).
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { fakeGemini } from './fake-gemini.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentcall-'));
const conf = path.join(tmp, 'etc');
fs.mkdirSync(conf);
for (const d of ['lib', 'run', 'log', 'spool', 'db']) fs.mkdirSync(path.join(tmp, d));
const put = (name, text) => fs.writeFileSync(path.join(conf, name), text);
const mods = fs.readdirSync('/usr/lib').map((d) => `/usr/lib/${d}/asterisk/modules`).find((p) => fs.existsSync(p)) || '/usr/lib/asterisk/modules';
put('asterisk.conf', `[directories]\nastetcdir=${conf}\nastmoddir=${mods}\nastvarlibdir=${tmp}/lib\nastdbdir=${tmp}/db\nastrundir=${tmp}/run\nastlogdir=${tmp}/log\nastspooldir=${tmp}/spool\nastdatadir=/usr/share/asterisk\n`);
put('modules.conf', '[modules]\nautoload=yes\nnoload=chan_sip.so\n');
put('logger.conf', '[general]\n[logfiles]\nfull => notice,warning,error,verbose\n');
put('pjsip.conf', `[t]\ntype=transport\nprotocol=udp\nbind=127.0.0.1:5099
[1001]\ntype=endpoint\ncontext=test\ndisallow=all\nallow=alaw,ulaw\nauth=1001\naors=1001\ndirect_media=no
[1001]\ntype=auth\nauth_type=userpass\nusername=1001\npassword=secret123
[1001]\ntype=aor\nmax_contacts=1\nremove_existing=yes\n`);
put('extensions.conf', `[test]
; 600: answers and plays speech-like audio, 601: never answers, 602: busy
exten => 600,1,Answer()
 same => n,Playtones(1000)
 same => n,Wait(30)
 same => n,Hangup()
exten => 601,1,Ringing()
 same => n,Wait(30)
exten => 602,1,Busy(5)
[caller]
exten => s,1,Answer()
 same => n,Playtones(1000)
 same => n,Wait(30)
`);

const ast = spawn('asterisk', ['-C', path.join(conf, 'asterisk.conf'), '-f', '-g'], { stdio: 'ignore' });
const cli = (cmd) => execFileSync('asterisk', ['-C', path.join(conf, 'asterisk.conf'), '-rx', cmd]).toString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, label, ms = 15000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } await sleep(150); }
  throw new Error('Timed out: ' + label);
};

const day = new Date(Date.now() + 2 * 86400000);
while (day.getDay() === 0) day.setDate(day.getDate() + 1);
const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
const log = { connections: [], tools: [], date, endCall: true };
const gemini = await fakeGemini(8799, log);
const BASE = 'http://localhost:8798';
const app = spawn('node', ['server/index.js'], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, PORT: '8798', DATA_DIR: path.join(tmp, 'data'), GEMINI_WS_URL: 'ws://127.0.0.1:8799', GEMINI_REST_URL: 'http://127.0.0.1:8799' } });
const api = async (url, method = 'GET', body) => {
  const r = await fetch(BASE + '/api' + url, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
};
const pass = (s) => console.log('PASS', s);
let code = 0;

try {
  await until(() => api('/state'), 'app start');
  await until(() => cli('core waitfullybooted'), 'asterisk start', 40000);

  await api('/keys', 'POST', { label: 'empty', key: 'AIza-NOQUOTA-000000' });
  await api('/keys', 'POST', { label: 'good', key: 'AIza-GOOD-1111111111' });
  await api('/sip', 'PUT', { server: '127.0.0.1', port: '5099', username: '1001', password: 'wrong' });
  await until(async () => (await api('/state')).sipStatus.state === 'error', 'wrong password detected');
  pass('wrong SIP password is reported');
  await api('/sip', 'PUT', { server: '127.0.0.1', port: '5099', username: '1001', password: 'secret123' });
  await until(async () => (await api('/state')).sipStatus.state === 'registered', 'register');
  pass('registered with Asterisk using digest auth');

  // BSNL-style account: the domain does not resolve, everything goes through the SIP proxy.
  await api('/sip', 'PUT', { server: 'voip.example.invalid', domain: 'voip.example.invalid', proxy: '127.0.0.1:5099', port: '', refresh: '60', username: '1001', password: 'secret123' });
  await until(async () => (await api('/state')).sipStatus.state === 'registered', 'register via proxy');
  pass('registered through a SIP proxy with an unresolvable domain');

  await api('/call', 'POST', { number: '600' });
  const done = await until(async () => (await api('/state')).calls[0]?.summary && (await api('/state')), 'outbound call', 30000);
  const call = done.calls[0];
  assert.equal(call.answered, true);
  assert.equal(call.endReason, 'Agent ended the call');
  assert.deepEqual(log.connections.slice(0, 2), ['AIza-NOQUOTA-000000', 'AIza-GOOD-1111111111']);
  assert.equal(done.keys[0].status, 'cooldown');
  pass('quota error on key 1 switched to key 2');
  assert.ok(log.loud > 8000, 'audio from phone did not reach the agent');
  pass('phone audio reaches the agent');
  assert.equal(done.appointments[0].time, '11:00');
  assert.equal(done.contacts[0].status, 'appointment');
  pass('agent booked an appointment into the CRM, hung up, summary saved');

  await api('/call', 'POST', { number: '601' });
  await until(async () => (await api('/state')).call?.status === 'ringing', 'ringing');
  await api('/call/hangup', 'POST', {});
  await until(() => cli('core show channels count').startsWith('0 active channels'), 'cancel');
  pass('cancel while ringing');

  await api('/call', 'POST', { number: '602' });
  await until(async () => { const s = await api('/state'); return !s.call && s.calls[0].number === '602' && /486/.test(s.calls[0].endReason); }, 'busy');
  pass('busy line is logged');

  log.endCall = false;
  log.loud = 0;
  cli('channel originate PJSIP/1001 extension s@caller');
  await until(async () => (await api('/state')).call?.status === 'in-call', 'auto answer');
  await until(() => log.loud > 4000, 'inbound audio');
  pass('incoming call is auto-answered with two-way media');
  await api('/keys', 'POST', { label: 'backup', key: 'AIza-BACKUP-2222222222' });
  await sleep(1000);
  log.dropMid = true;
  await until(() => log.connections.at(-1) === 'AIza-BACKUP-2222222222', 'mid-call switch');
  await until(async () => /backup/.test((await api('/state')).call?.agentStatus), 'backup ready');
  assert.match(log.setup.systemInstruction.parts[0].text, /Conversation so far/);
  assert.equal((await api('/state')).call.status, 'in-call');
  pass('key failing mid-call switches without dropping the phone call');
  cli('channel request hangup all');
  await until(async () => { const s = await api('/state'); return !s.call && s.calls[0].direction === 'inbound'; }, 'remote hangup');
  pass('remote hangup ends the call');

  // Agent audio must really arrive at the phone server.
  await api('/call', 'POST', { number: '600' });
  await until(async () => (await api('/state')).call?.status === 'in-call', 'second call');
  const rtp = await until(() => { const t = cli('pjsip show channelstats'); return /1001/.test(t) && t; }, 'rtp stats');
  await sleep(2000);
  console.log(cli('pjsip show channelstats').trim().split('\n').slice(-4).join('\n'));
  await api('/call/hangup', 'POST', {});
  await until(() => cli('core show channels count').startsWith('0 active channels'), 'our BYE');
  pass('our hang up clears the call on the server');

  const ws = new WebSocket('ws://localhost:8798/ws/test');
  let bytes = 0;
  ws.on('message', (m, binary) => { if (binary) bytes += m.length; });
  await until(() => bytes >= 48000, 'browser test audio');
  ws.close();
  pass('browser test call plays agent audio');

  const bad = await fetch(BASE + '/api/state', { headers: { origin: 'https://evil.example' } });
  assert.equal(bad.status, 403);
  await assert.rejects(new Promise((res, rej) => { const w = new WebSocket('ws://localhost:8798/ws/events', { origin: 'https://evil.example' }); w.on('open', res); w.on('error', rej); }));
  pass('other websites cannot reach the app');
} catch (e) {
  code = 1;
  console.error('FAIL', e);
  try { console.error(fs.readFileSync(path.join(tmp, 'log/full'), 'utf8').split('\n').slice(-40).join('\n')); } catch { /* no log */ }
}
app.kill();
ast.kill('SIGKILL');
gemini.close();
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(code);
