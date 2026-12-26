// Auto calling: ring a chosen list one person at a time, with a random pause between calls.
import { randomInt } from 'node:crypto';
import { data, save, uid } from './store.js';
import { usableKeys } from './keys.js';

export const LIMITS = { minGap: 45, maxGap: 3600, earliest: '09:00', latest: '21:00', maxList: 200 };
const RING_SECONDS = 45;
const NO_ANSWER = /^(408|480|486|487|600|603)\b|Cancelled|No answer|Not answered/i;
// Faults of the line or the AI, not of one number. Three in a row pause the list.
const LINE_FAULT = /^(401|403|407|500|502|503|504)\b|No response|password|API key|Gemini|not registered/i;

const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

export class AutoCall {
  constructor(calls, { now = () => Date.now(), random = randomInt } = {}) {
    Object.assign(this, { calls, now, random, faults: 0, busy: false });
    const c = data().campaign;
    if (c) { // never start dialling by itself after a restart
      for (const i of c.items) if (i.status === 'calling') Object.assign(i, { status: 'failed', note: 'App closed during the call' });
      if (c.status === 'running') Object.assign(c, { status: 'paused', nextAt: null, message: 'The app was restarted. Press Resume to continue.' });
      save();
    }
    calls.on('finished', (rec, reason) => this.finished(rec, reason));
  }

  get campaign() { return data().campaign; }

  changed() { save(); this.calls.emit('update', { type: 'data' }); }

  say(message) { if (this.campaign.message !== message) { this.campaign.message = message; this.changed(); } }

  settings(input = {}) {
    const s = { ...data().autocall, ...input };
    const gapMin = Math.round(Number(s.gapMin)), gapMax = Math.round(Number(s.gapMax));
    if (!(gapMin >= LIMITS.minGap)) throw new Error(`The shortest gap is ${LIMITS.minGap} seconds`);
    if (!(gapMax >= gapMin && gapMax <= LIMITS.maxGap)) throw new Error(`The longest gap must be between the shortest gap and ${LIMITS.maxGap} seconds`);
    const time = /^([01]\d|2[0-3]):[0-5]\d$/;
    if (!time.test(s.from) || !time.test(s.to) || s.from >= s.to) throw new Error('Set the calling hours');
    if (s.from < LIMITS.earliest || s.to > LIMITS.latest) throw new Error(`Calling hours must be between ${LIMITS.earliest} and ${LIMITS.latest}`);
    return { gapMin, gapMax, from: s.from, to: s.to };
  }

  start({ contactIds, ...input }) {
    if (['running', 'paused'].includes(this.campaign?.status)) throw new Error('A list is already active. Stop it first.');
    const settings = this.settings(input);
    const seen = new Set();
    const items = [];
    for (const id of contactIds || []) {
      const c = data().contacts.find((x) => x.id === id);
      const number = c && String(c.phone).replace(/\D/g, '').slice(-10);
      if (!c || c.doNotCall || !number || seen.has(number)) continue; // same number twice is called once
      seen.add(number);
      items.push({ id: uid(), contactId: c.id, name: c.name, phone: c.phone, status: 'waiting', note: '', duration: 0 });
    }
    if (!items.length) throw new Error('Choose at least one contact that can be called');
    if (items.length > LIMITS.maxList) throw new Error(`Choose up to ${LIMITS.maxList} contacts at a time`);
    this.ready();
    data().autocall = { ...data().autocall, ...settings };
    data().campaign = { status: 'running', items, ...settings, nextAt: null, message: '' };
    this.faults = 0;
    this.changed();
  }

  ready() {
    if (this.calls.sipStatus().state !== 'registered') throw new Error('The phone line is not connected');
    if (!usableKeys().length) throw new Error('Add a working API key first');
  }

  pause(message = 'Paused') {
    if (this.campaign?.status !== 'running') return;
    Object.assign(this.campaign, { status: 'paused', nextAt: null, message });
    this.changed();
  }

  resume() {
    if (this.campaign?.status !== 'paused') throw new Error('Nothing to resume');
    this.ready();
    this.faults = 0;
    Object.assign(this.campaign, { status: 'running', nextAt: null, message: '' });
    this.changed();
  }

  // Stops dialling. A call that is already going on is left to finish.
  stop() {
    if (!['running', 'paused'].includes(this.campaign?.status)) return;
    Object.assign(this.campaign, { status: 'stopped', nextAt: null, message: 'Stopped' });
    this.changed();
  }

  gap() { const { gapMin, gapMax } = this.campaign; return this.random(gapMin, gapMax + 1) * 1000; }

  async tick() {
    const c = this.campaign;
    if (!c || this.busy) return;
    const current = c.items.find((i) => i.status === 'calling');
    if (current) {
      const rec = this.calls.active;
      if (rec?.tag === current.id && !rec.answeredAt && this.now() - new Date(rec.startedAt) > RING_SECONDS * 1000) this.calls.hangup('No answer');
      return;
    }
    if (c.status !== 'running') return;
    if (this.calls.active) { c.nextAt = null; data().lastAutoEnd = this.now(); return this.say('Waiting for the current call to finish'); }
    const time = hhmm(new Date(this.now()));
    if (time < c.from || time >= c.to) { c.nextAt = null; return this.say(`Outside calling hours. Continues at ${c.from}.`); }
    if (!c.nextAt) { // first call starts at once; after any earlier call the random gap applies
      c.nextAt = data().lastAutoEnd ? Math.max(this.now(), data().lastAutoEnd + this.gap()) : this.now();
      c.message = '';
      this.changed();
    }
    if (this.now() < c.nextAt) return;

    const item = c.items.find((i) => i.status === 'waiting');
    if (!item) return this.complete();
    const contact = data().contacts.find((x) => x.id === item.contactId);
    if (!contact || contact.doNotCall) {
      Object.assign(item, { status: 'skipped', note: contact ? 'Do not call' : 'Contact deleted' });
      return this.changed();
    }
    try { this.ready(); } catch (e) { return this.pause(e.message); }

    Object.assign(item, { status: 'calling', phone: contact.phone, at: new Date(this.now()).toISOString() });
    c.nextAt = null;
    c.message = '';
    this.changed();
    this.busy = true;
    try { await this.calls.dial(contact.phone, item.id); }
    catch (e) { if (item.status === 'calling') this.finished({ tag: item.id }, e.message); }
    finally { this.busy = false; }
  }

  finished(rec, reason) {
    const c = this.campaign;
    const item = c?.items.find((i) => i.id === rec.tag && i.status === 'calling');
    if (!item) return;
    const answered = !!rec.answeredAt;
    Object.assign(item, {
      status: answered ? 'done' : NO_ANSWER.test(reason) ? 'no_answer' : 'failed',
      note: reason || '', duration: answered ? Math.round((this.now() - new Date(rec.answeredAt)) / 1000) : 0
    });
    data().lastAutoEnd = this.now();
    this.faults = !answered && LINE_FAULT.test(reason) ? this.faults + 1 : 0;
    if (c.status === 'running') {
      if (!c.items.some((i) => i.status === 'waiting')) return this.complete();
      if (this.faults >= 3) return this.pause(`Paused after 3 failures in a row: ${reason}`);
      c.nextAt = this.now() + this.gap();
    }
    this.changed();
  }

  complete() {
    Object.assign(this.campaign, { status: 'finished', nextAt: null, message: 'All contacts have been tried' });
    this.changed();
  }
}
