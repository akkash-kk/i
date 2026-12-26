// Glue between the phone line (or browser test mic) and the voice agent.
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { data, save, uid, digits, findContactByPhone, upsertContact, recordingDir } from './store.js';
import { WavRecorder } from './recorder.js';
import { SipUA } from './sip/ua.js';
import { LiveAgent, summarize } from './gemini.js';
import { resampler } from './audio.js';
import { usableKeys } from './keys.js';

export class CallManager extends EventEmitter {
  constructor() {
    super();
    this.ua = null;
    this.active = null;
    this.traceLines = [];
  }

  // Everything the phone line and the agent did, newest last. Shown on the Phone line page for troubleshooting.
  trace(text) {
    const t = new Date();
    const stamp = `${t.toLocaleTimeString('en-GB')}.${String(t.getMilliseconds()).padStart(3, '0')}`;
    this.traceLines.push(`[${stamp}] ${text}`);
    if (this.traceLines.length > 250) this.traceLines.shift();
    if (process.env.SIP_DEBUG) console.log(`[${stamp}] ${text}`);
  }

  sipStatus() { return this.ua?.status || { state: 'offline', message: '' }; }

  snapshot() {
    const c = this.active;
    if (!c) return null;
    const { id, direction, number, name, status, transcript, events, startedAt, answeredAt, agentStatus, test } = c;
    return { id, direction, number, name, status, transcript, events, startedAt, answeredAt, agentStatus, test };
  }

  changed() { this.emit('update', { type: 'call', call: this.snapshot(), sip: this.sipStatus() }); }

  async connectSip() {
    if (this.active?.sip) throw new Error('Finish the current call first');
    await this.ua?.stop();
    this.ua = new SipUA({ ...data().sip }, (t) => this.trace(t));
    this.ua.on('status', () => this.changed());
    this.ua.on('incoming', (call) => this.incoming(call));
    try { await this.ua.start(); }
    catch (e) { this.ua.setStatus('error', e.message); throw e; }
  }

  async disconnectSip() { await this.ua?.stop(); this.changed(); }

  create({ direction, number, test = false }) {
    const contact = test ? null : findContactByPhone(number);
    const rec = {
      id: uid(), direction, number, name: contact?.name || '', status: direction === 'inbound' ? 'ringing' : 'calling',
      transcript: [], events: [], startedAt: new Date().toISOString(), answeredAt: null, agentStatus: '', test
    };
    this.active = rec;
    return { rec, contact };
  }

  makeAgent(rec, contact) {
    const agent = new LiveAgent({
      direction: rec.direction, number: rec.number, contact, test: rec.test, transcript: rec.transcript,
      endRequested: () => {
        // A silent line at pickup must not make the agent hang up on its own.
        const heard = rec.transcript.some((t) => t.role === 'caller');
        const secs = rec.answeredAt ? (Date.now() - new Date(rec.answeredAt)) / 1000 : 0;
        if (!heard && secs < 25) return { ok: false, error: 'Do not end the call yet. The caller has not spoken. Ask if they can hear you and wait for the answer.' };
        rec.endRequested = true;
        setTimeout(() => this.finishWhenQuiet(rec), 1500);
        return { ok: true };
      }
    });
    rec.agent = agent;
    agent.on('status', (s) => { rec.agentStatus = s; rec.events.push(s); this.trace(`AI: ${s}`); this.changed(); });
    agent.on('transcript', (role, text) => {
      rec.lastSound = Date.now();
      if (role === 'caller') rec.nudges = 0;
      const last = rec.transcript.at(-1);
      if (last && last.role === role && !last.done) last.text += text;
      else rec.transcript.push({ role, text });
      this.changed();
    });
    agent.on('turn', () => { const last = rec.transcript.at(-1); if (last) last.done = true; });
    agent.on('tool', (t) => { rec.events.push(`${t.name.replaceAll('_', ' ')}: ${t.response.ok ? 'done' : t.response.error}`); this.changed(); });
    agent.on('fatal', (reason) => { rec.agentStatus = reason; rec.events.push(reason); this.trace(`AI fatal: ${reason}`); this.hangup(reason); });
    return agent;
  }

  // Let the goodbye finish playing before hanging up.
  finishWhenQuiet(rec, tries = 40) {
    if (this.active !== rec) return;
    const pending = rec.sip ? rec.sip.media.queuedMs : Math.max(0, (rec.playUntil || 0) - Date.now());
    if (pending > 100 && tries > 0) return setTimeout(() => this.finishWhenQuiet(rec, tries - 1), 250);
    this.hangup('Agent ended the call');
  }

  wirePhone(rec, sipCall) {
    rec.sip = sipCall;
    const up = resampler(2, 1), down = resampler(1, 3);
    const agent = rec.agent;
    sipCall.media.on('audio', (pcm) => agent.sendAudio(up(pcm)));
    sipCall.on('ringing', () => this.trace('-- Phone is ringing'));
    agent.on('audio', (pcm) => sipCall.media.write(down(pcm)));
    agent.on('interrupted', () => sipCall.media.flush());
    sipCall.on('ringing', () => { rec.status = 'ringing'; this.changed(); });
    sipCall.on('answered', () => {
      sipCall.media.live = true; // from now on the agent hears the caller
      this.trace('-- Call answered, agent greets');
      this.startRecording(rec, sipCall);
      this.answered(rec);
      agent.greet();
    });
    sipCall.on('ended', (reason) => { this.trace(`-- Call ended: ${reason}`); this.finish(rec, reason); });
  }

  startRecording(rec, sipCall) {
    if (!data().recording.enabled) return;
    try {
      const t = new Date(rec.answeredAt || Date.now());
      const p = (n) => String(n).padStart(2, '0');
      const stamp = `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}-${p(t.getMinutes())}-${p(t.getSeconds())}`;
      const who = digits(rec.number) || 'unknown';
      const file = path.join(recordingDir(), `${stamp}_${rec.direction === 'inbound' ? 'in' : 'out'}_${who}_${rec.id}.wav`);
      sipCall.media.record(new WavRecorder(file));
      rec.recordingFile = file;
      this.trace(`-- Recording to ${file}`);
    } catch (e) {
      this.trace(`-- Recording failed: ${e.message}`);
    }
  }

  answered(rec) {
    rec.status = 'in-call';
    rec.answeredAt = new Date().toISOString();
    const max = Math.max(1, Number(data().agent.maxCallMinutes) || 10);
    rec.limit = setTimeout(() => this.hangup('Maximum call length reached'), max * 60_000);
    this.watchSilence(rec);
    this.changed();
  }

  // The voice model only replies after it hears something. When the line stays quiet, prompt it to carry on.
  watchSilence(rec) {
    rec.lastSound = Date.now();
    rec.nudges = 0;
    rec.quiet = setInterval(() => {
      if (this.active !== rec || rec.endRequested) return;
      const playing = rec.sip ? rec.sip.media.queuedMs > 100 : (rec.playUntil || 0) > Date.now();
      if (playing || !rec.agent?.ready) { rec.lastSound = Date.now(); return; }
      const wait = Math.min(30, Math.max(4, Number(data().agent.silenceSeconds) || 6)) * 1000;
      if (rec.nudges >= 3 || Date.now() - rec.lastSound < wait) return;
      rec.lastSound = Date.now();
      this.trace(`-- Caller is quiet, asking the agent to continue (${++rec.nudges} of 3)`);
      rec.agent.nudge(rec.nudges);
    }, 500);
  }

  async dial(number, tag) {
    if (this.active) throw new Error('Another call is in progress');
    if (!usableKeys().length) throw new Error('Add a working API key first');
    const contact = findContactByPhone(number);
    if (contact?.doNotCall) throw new Error('This contact is marked Do Not Call');
    if (!this.ua) throw new Error('Connect the SIP line in Settings first');
    const sipCall = await this.ua.call(number);
    if (this.active) throw new Error('Another call is in progress');
    const { rec, contact: known } = this.create({ direction: 'outbound', number: sipCall.number });
    rec.tag = tag; // set for auto calls
    const agent = this.makeAgent(rec, known);
    this.wirePhone(rec, sipCall);
    this.changed();
    try {
      agent.start(); // connect while the phone rings, so the greeting is instant
      if (this.active === rec) await this.ua.startCall(sipCall);
    } catch (e) {
      this.finish(rec, e.message);
      throw e;
    }
  }

  incoming(sipCall) {
    // Busy, or nobody who could talk: do not pick up.
    this.trace(`-- Incoming call from ${sipCall.number}${this.active ? ' (busy, rejected)' : ''}`);
    if (this.active) return sipCall.reject(486);
    const { rec, contact } = this.create({ direction: 'inbound', number: sipCall.number });
    const agent = this.makeAgent(rec, contact);
    this.wirePhone(rec, sipCall);
    this.changed();
    if (data().agent.autoAnswer && usableKeys().length) {
      agent.start();
      // Answer after the agent is ready (or after 6s at the latest).
      const started = Date.now();
      const wait = setInterval(() => {
        if (this.active !== rec || rec.status !== 'ringing') return clearInterval(wait);
        if (agent.ready || Date.now() - started > 6000) { clearInterval(wait); sipCall.answer().catch((e) => this.hangup(e.message)); }
      }, 200);
    }
  }

  async answer() {
    const rec = this.active;
    if (!rec?.sip || rec.direction !== 'inbound' || rec.status !== 'ringing') throw new Error('No incoming call');
    if (!usableKeys().length) throw new Error('Add a working API key first');
    if (!rec.agent.ws) rec.agent.start();
    await rec.sip.answer();
  }

  // Browser test mode: your microphone plays the caller.
  startTest(client) {
    if (this.active) throw new Error('Another call is in progress');
    if (!usableKeys().length) throw new Error('Add a working API key first');
    const { rec } = this.create({ direction: 'inbound', number: 'browser-test', test: true });
    const agent = this.makeAgent(rec, null);
    rec.client = client;
    agent.on('audio', (pcm) => {
      rec.playUntil = Math.max(rec.playUntil || 0, Date.now()) + pcm.length / 24;
      client.audio(pcm);
    });
    agent.on('interrupted', () => { rec.playUntil = 0; client.flush(); });
    this.answered(rec);
    agent.start();
    agent.greet();
    return rec;
  }

  hangup(reason = 'Hung up') {
    const rec = this.active;
    if (!rec) return;
    rec.hangupReason = reason;
    if (rec.sip && rec.sip.state !== 'ended') rec.sip.hangup(reason);
    else this.finish(rec, reason);
  }

  finish(rec, reason) {
    if (rec.finished) return;
    rec.finished = true;
    clearTimeout(rec.limit);
    rec.agent?.close();
    rec.client?.close();
    if (this.active === rec) this.active = null;
    clearInterval(rec.quiet);
    if (!rec.test) this.log(rec, rec.hangupReason || reason);
    this.emit('finished', rec, rec.hangupReason || reason);
    this.changed();
  }

  log(rec, reason) {
    // Withheld caller ID: log the call without creating a contact.
    const contact = digits(rec.number) ? upsertContact(rec.number, {}) : { id: null, name: '', status: '' };
    if (contact.status === 'new' && rec.answeredAt && rec.transcript.some((t) => t.role === 'caller')) contact.status = 'contacted';
    const call = {
      id: rec.id, contactId: contact.id, number: rec.number, name: contact.name, direction: rec.direction,
      startedAt: rec.startedAt, duration: rec.answeredAt ? Math.round((Date.now() - new Date(rec.answeredAt)) / 1000) : 0,
      answered: !!rec.answeredAt, endReason: reason, transcript: rec.transcript.map(({ role, text }) => ({ role, text })),
      events: rec.events, summary: null, recordingFile: rec.recordingFile || ''
    };
    data().calls.unshift(call);
    data().calls.length = Math.min(data().calls.length, 2000);
    save();
    this.emit('update', { type: 'data' });
    if (call.transcript.length > 1) {
      summarize(call.transcript)
        .then((s) => { call.summary = s; save(); this.emit('update', { type: 'data' }); })
        .catch((e) => console.warn('Summary failed:', e.message));
    }
  }
}
