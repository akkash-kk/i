import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { data, save, uid, upsertContact, digits, recordingDir } from './store.js';
import { listKeys, addKey, publicKey, resetKey } from './keys.js';
import { book, freeSlots } from './schedule.js';
import { testKey } from './gemini.js';
import { CallManager } from './calls.js';
import { AutoCall } from './autocall.js';
import { watchRouter, routerInfo, saveRouter, startWindow } from './router.js';
import { fromBuffer, toBuffer } from './audio.js';

const PORT = Number(process.env.PORT) || 8787;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const calls = new CallManager();
const autocall = new AutoCall(calls);
setInterval(() => autocall.tick().catch((e) => console.warn('Auto call:', e.message)), 1000).unref();
const app = express();

// This server holds API keys and can place calls, so it only listens on this computer
// and refuses requests that arrive under another host name or from another website.
const LOCAL = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
const originOk = (req) => !req.headers.origin || LOCAL.test(req.headers.origin.replace(/^https?:\/\//, ''));
app.use((req, res, next) => (LOCAL.test(req.headers.host || '') && originOk(req) ? next() : res.status(403).send('Forbidden')));
app.use(express.json({ limit: '1mb' }));

const api = express.Router();
const route = (method, url, handler) => api[method](url, async (req, res) => {
  try { res.json((await handler(req)) ?? { ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
const changed = () => calls.emit('update', { type: 'data' });
const find = (list, id) => { const x = list.find((i) => i.id === id); if (!x) throw new Error('Not found'); return x; };
const pickFields = (body, fields) => Object.fromEntries(fields.filter((f) => body[f] !== undefined).map((f) => [f, body[f]]));
const CONTACT = ['name', 'phone', 'email', 'company', 'status', 'interest', 'notes', 'doNotCall', 'followUpAt'];

route('get', '/state', () => ({
  contacts: data().contacts, calls: data().calls, appointments: data().appointments, keys: listKeys().map(publicKey),
  agent: data().agent, sip: { ...data().sip, password: '', hasPassword: !!data().sip.password },
  recording: { ...data().recording, dir: recordingDir() },
  sipStatus: calls.sipStatus(), call: calls.snapshot(), autocall: data().autocall, campaign: data().campaign, router: routerInfo()
}));

route('post', '/autocall/start', ({ body }) => { autocall.start(body || {}); });
route('post', '/autocall/pause', () => { autocall.pause(); });
route('post', '/autocall/resume', () => { autocall.resume(); });
route('post', '/autocall/stop', () => { autocall.stop(); });

route('put', '/recording', ({ body }) => {
  const folder = String(body.folder || '').trim();
  fs.mkdirSync(path.resolve(folder || 'recordings'), { recursive: true }); // fails with a clear error if the folder is not usable
  data().recording = { enabled: !!body.enabled, folder }; save(); changed();
});
// Play or download a recording. The file is looked up from the call record, never from a path in the URL.
api.get('/calls/:id/recording', (req, res) => {
  const c = data().calls.find((x) => x.id === req.params.id);
  if (!c?.recordingFile || !fs.existsSync(c.recordingFile)) return res.status(404).json({ error: 'Recording not found' });
  res.sendFile(path.resolve(c.recordingFile), { headers: { 'Content-Disposition': `inline; filename="${path.basename(c.recordingFile)}"` } });
});

route('put', '/agent', ({ body }) => {
  const next = { ...data().agent, ...pickFields(body, Object.keys(data().agent)) };
  if (!/^\d\d:\d\d$/.test(next.openTime) || !/^\d\d:\d\d$/.test(next.closeTime)) throw new Error('Set opening and closing time');
  data().agent = next; save(); changed();
});

route('put', '/sip', async ({ body }) => {
  const sip = { ...data().sip, ...pickFields(body, ['server', 'port', 'username', 'authUser', 'domain', 'proxy', 'publicAddress', 'refresh', 'localPort', 'rtpStart', 'rtpEnd', 'displayName']) };
  for (const k of Object.keys(sip)) if (typeof sip[k] === 'string') sip[k] = sip[k].trim();
  if (body.password) sip.password = body.password;
  sip.enabled = true;
  data().sip = sip; save();
  await calls.connectSip();
});
route('get', '/sip/trace', () => ({ trace: calls.traceLines.join('\n') }));
route('delete', '/sip/trace', () => { calls.traceLines.length = 0; });
route('post', '/sip/disconnect', async () => { data().sip.enabled = false; save(); await calls.disconnectSip(); });

route('put', '/router', ({ body }) => { saveRouter(body || {}); changed(); });
route('post', '/router/fix', () => { startWindow(0); });

route('post', '/keys', ({ body }) => { addKey(body.label, body.key); changed(); });
route('patch', '/keys/:id', ({ params, body }) => {
  const k = find(listKeys(), params.id);
  if (body.enabled !== undefined) k.enabled = !!body.enabled;
  if (body.reset) resetKey(k);
  if (body.moveUp) { const list = listKeys(); const i = list.indexOf(k); if (i > 0) [list[i - 1], list[i]] = [k, list[i - 1]]; }
  save(); changed();
});
route('delete', '/keys/:id', ({ params }) => { data().keys = listKeys().filter((k) => k.id !== params.id); save(); changed(); });
route('post', '/keys/:id/test', async ({ params }) => { const r = await testKey(find(listKeys(), params.id)); changed(); return r; });

route('post', '/contacts', ({ body }) => {
  if (digits(body.phone).length < 3) throw new Error('Phone number is required');
  upsertContact(body.phone, pickFields(body, CONTACT)); changed();
});
route('post', '/contacts/import', ({ body }) => {
  let added = 0;
  for (const row of (body.rows || []).slice(0, 5000)) if (digits(row.phone).length >= 6) { upsertContact(row.phone, pickFields(row, ['name', 'email', 'company', 'notes'])); added++; }
  changed(); return { added };
});
route('patch', '/contacts/:id', ({ params, body }) => { Object.assign(find(data().contacts, params.id), pickFields(body, CONTACT)); save(); changed(); });
route('delete', '/contacts/:id', ({ params }) => { data().contacts = data().contacts.filter((c) => c.id !== params.id); save(); changed(); });

route('get', '/slots', ({ query }) => ({ slots: freeSlots(String(query.date)) }));
route('post', '/appointments', ({ body }) => {
  const contact = body.phone ? upsertContact(body.phone, { name: body.name }) : null;
  const r = book({ ...body, contactId: contact?.id, source: 'manual' });
  if (!r.ok) throw new Error(r.error);
  changed();
});
route('patch', '/appointments/:id', ({ params, body }) => {
  const appt = find(data().appointments, params.id);
  if (body.date || body.time) { // reschedule
    if (!freeSlots(String(body.date)).includes(body.time)) throw new Error('That time is not available');
    Object.assign(appt, { date: body.date, time: body.time, status: 'booked' });
  } else {
    if (!['booked', 'done', 'cancelled', 'no_show'].includes(body.status)) throw new Error('Bad status');
    appt.status = body.status;
  }
  save(); changed();
});

route('post', '/call', async ({ body }) => calls.dial(String(body.number || '')));
route('post', '/call/answer', async () => calls.answer());
route('post', '/call/hangup', () => { calls.hangup(); });

app.use('/api', api);
const dist = path.join(root, 'dist');
if (fs.existsSync(dist)) app.use(express.static(dist));

const server = http.createServer(app);
const events = new WebSocketServer({ noServer: true });
const testAudio = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

server.on('upgrade', (req, socket, head) => {
  const target = { '/ws/events': events, '/ws/test': testAudio }[req.url];
  if (!target || !LOCAL.test(req.headers.host || '') || !originOk(req)) return socket.destroy();
  target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req));
});

calls.on('update', (msg) => { const s = JSON.stringify(msg); for (const ws of events.clients) if (ws.readyState === 1) ws.send(s); });

testAudio.on('connection', (ws) => {
  let rec;
  try {
    rec = calls.startTest({
      audio: (pcm) => ws.readyState === 1 && ws.send(toBuffer(pcm)),
      flush: () => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'flush' })),
      close: () => ws.close()
    });
  } catch (e) { ws.send(JSON.stringify({ type: 'error', error: e.message })); return ws.close(); }
  ws.on('message', (m, binary) => { if (binary) rec.agent.sendAudio(fromBuffer(m)); });
  ws.on('close', () => { if (calls.active === rec) calls.hangup('Test ended'); });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`AgentCall CRM running at http://localhost:${PORT}`);
  if (!fs.existsSync(dist)) console.log('UI not built yet. Run: npm start');
  if (data().sip.enabled) calls.connectSip().catch((e) => console.warn('SIP:', e.message));
  watchRouter({
    onChange: changed,
    callActive: () => !!calls.active?.sip,
    onFixed: async () => { // register the line again if it is not connected
      if (data().sip.enabled && !calls.active && calls.sipStatus().state !== 'registered') await calls.connectSip().catch((e) => console.warn('SIP:', e.message));
    }
  });
});

for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, async () => { calls.hangup('App closed'); await calls.disconnectSip(); process.exit(0); });
