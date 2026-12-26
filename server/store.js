// Tiny JSON-file database. No native modules, so it installs cleanly on Windows.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DIR = process.env.DATA_DIR || path.resolve('data');
const FILE = path.join(DIR, 'db.json');


// Sequel Box sales content. Edit anytime on the AI agent page; these only fill fields that are empty.
const SALES = {
  goal: [
    'You are the friendly sales executive of Sequel Box. Find out what the person needs, advise them for free, and get them interested in a meeting with the team. Follow this order, one step at a time, never rushing:',
    '1) Ask what business they run and what they want (website, mobile app, billing, CRM/ERP, automation, AI calling).',
    '2) Listen, then suggest 2 or 3 features that really fit their business (online booking, orders, payments, billing, customer login, WhatsApp, admin dashboard). Free advice, no obligation.',
    '3) Main offer: website plus mobile app for Rs 9,000 one time. Sequel Box charges no platform fee and no server fee for 3 years. Most other companies charge about Rs 299 per month for that, which is about Rs 10,764 over 3 years, more than our whole price. Say this naturally, once.',
    '4) If they hesitate on price, do not drop the price. Convince with value: features they asked for are included in the plan, free small changes, quick support. Handle each doubt calmly and honestly. If they push for a lower price, say you will ask the owner and the team will call back with the best offer, and save that in the lead note.',
    '5) If they are interested: collect name, business name, phone or WhatsApp and email, save_lead, and book a free discussion with the team (check_availability, then book_appointment).',
    '6) If they say they do not need an app or website, move to the next offer once: an AI voice calling agent, one-time Rs 19,000 with the limits in the pricing section. It answers and makes calls 24/7, books appointments, and gives a dashboard to see appointments and bookings. Explain the two setup options (virtual number, or their own broadband phone line) briefly, one at a time.',
    '7) If they say no to everything, thank them warmly, ask if you may call again later, save_lead with status not_interested, and end the call. Never pressure.'
].join('\n'),
  about: 'Sequel Box is a software company. We build mobile apps and websites, custom software such as CRM, ERP and billing software, AI and automation, and AI voice calling agents for businesses.',
  services: [
    'Mobile app plus website for businesses.',
    'Custom software: CRM, ERP, billing software.',
    'AI and automation for business work.',
    'AI voice calling agent that answers and makes calls, books appointments, and shows everything in a dashboard.'
  ].join('\n'),
  pricing: [
    'Website plus mobile app: Rs 9,000 one time. No platform fee and no server fee from Sequel Box for 3 years (others usually charge about Rs 299 per month, about Rs 10,764 over 3 years).',
    'AI voice calling agent: one-time Rs 19,000 with the limits below. The customer gets a dashboard showing appointments, bookings and call history.',
    'Voice agent, option 1, no phone line yet: we buy a virtual number and set everything up for Rs 9,000 setup. Call charges are paid to the number provider by the customer, as per the provider plan. Some providers have very low or even zero per-minute charges, so the team will check the best plan for them.',
    'Voice agent, option 2, they already have a broadband phone line (SIP): we connect the agent to it. Rs 19,000 one time, with the limits below.',
    'Limits, say them honestly and never promise unlimited minutes: each call can last up to 15 minutes. There is no daily or monthly cutoff from the AI side; calls run 24/7. The real limit is how many calls happen at the same time. Roughly 5 to 10 calls at once on the free AI plan, and roughly 25 to 40 at once on a paid AI plan.',
    'You may not reduce any price or invent a discount. You may add value (features, free small changes, support). For any lower-price request, the owner will call back.'
  ].join('\n'),
  faqs: [
    'Q: Why so cheap? A: One-time price, and we do not charge platform or server fees for 3 years.',
    'Q: Any monthly payment? A: No monthly platform or server fee from Sequel Box for 3 years.',
    'Q: Domain name, Google Play or Apple developer account, payment gateway charges? A: Those are charged by Google, Apple or the domain company, not by Sequel Box. Do not promise they are included; say the team will explain exactly at the meeting.',
    'Q: Can I add features? A: Yes, tell us what you need and the team will confirm what is included.',
    'Q: Can the voice agent speak Tamil? A: Yes, Tamil, English and Tanglish.',
    'Q: Does the voice agent have unlimited minutes? A: No. Each call is up to 15 minutes, and the limit is how many calls run at the same time.'
  ].join('\n')
};
const OLD_GOAL = 'Understand what the caller needs, answer questions about our services, collect their name and requirement, and book an appointment if they are interested.';

const defaults = {
  // Same as the working MicroSIP account (BSNL FTTH): public address Auto, source port 5060, refresh 300.
  // Only the password is left for you to enter.
  sip: { server: 'tn.ftthvoip.bsnl.in', port: '', username: '914651243734', authUser: '914651243734', password: '', domain: 'tn.ftthvoip.bsnl.in', proxy: '10.187.10.200', publicAddress: '', refresh: '300', localPort: '5060', rtpStart: '4000', rtpEnd: '4100', displayName: '', enabled: false },
  // Call recording: stereo WAV per phone call (left = caller, right = agent). Empty folder = ./recordings
  recording: { enabled: true, folder: '' },
  agent: {
    agentName: 'Riya',
    businessName: 'Sequel Box',
    about: SALES.about,
    services: SALES.services,
    pricing: SALES.pricing,
    faqs: SALES.faqs,
    goal: SALES.goal,
    personality: 'Warm, friendly, easy-going and genuinely helpful, like a real person on a phone call. Short natural sentences, a bit of humour, never robotic.',
    speakStyle: 'tanglish', // tanglish | tamil | hinglish | english
    language: '', // extra language notes, optional
    greetingInbound: 'வணக்கம் sir, Sequel Box-ல இருந்து ரியா பேசுறேன். சொல்லுங்க sir, எப்படி help பண்ணலாம்?',
    greetingOutbound: 'வணக்கம் sir, நான் ரியா பேசுறேன், Sequel Box-ல இருந்து. இப்போ ஒரு நிமிஷம் பேசலாமா?',
    voice: 'Kore',
    model: 'gemini-4-live',
    summaryModel: 'gemini-flash-latest',
    workDays: [1, 2, 3, 4, 5, 6],
    openTime: '10:00',
    closeTime: '19:00',
    slotMinutes: 30,
    autoAnswer: true,
    silenceSeconds: 6,
    maxCallMinutes: 10
  },
  autocall: { gapMin: 45, gapMax: 300, from: '10:00', to: '19:00' },
  campaign: null, lastAutoEnd: 0,
  keys: [], contacts: [], calls: [], appointments: []
};

fs.mkdirSync(DIR, { recursive: true });
let db = structuredClone(defaults);
if (fs.existsSync(FILE)) {
  const saved = JSON.parse(fs.readFileSync(FILE, 'utf8')); // a corrupt file must stop startup, never be overwritten
  db = { ...db, ...saved, sip: { ...db.sip, ...saved.sip }, agent: { ...db.agent, ...saved.agent }, recording: { ...db.recording, ...saved.recording }, autocall: { ...db.autocall, ...saved.autocall } };
  // Earlier versions saved a fixed public address and source port 5080. MicroSIP uses Auto and 5060.
  if (db.sip.publicAddress === '10.146.197.103') db.sip.publicAddress = '';
  if (db.sip.localPort === '5080') db.sip.localPort = '5060';
  // BSNL rejects a 60 s registration (423 Interval Too Brief).
  if (db.sip.proxy === '10.187.10.200' && db.sip.refresh === '60') db.sip.refresh = '300';
  // Older saves still hold the English defaults. Move those (and only those) to the Chennai Tanglish defaults.
  const old = { language: 'Start in English. Switch to Hindi or Hinglish if the caller speaks it.',
    greetingInbound: 'Hello, thank you for calling Sequel Box. This is Riya. How can I help you?',
    greetingOutbound: 'Hello, this is Riya calling from Sequel Box. Is this a good time to talk for a minute?' };
  for (const k of ['about', 'services', 'pricing', 'faqs']) if (!String(db.agent[k] || '').trim()) db.agent[k] = SALES[k]; // empty -> Sequel Box text
  if (db.agent.goal === OLD_GOAL) db.agent.goal = SALES.goal;
  if (db.agent.model === 'gemini-3.8-live') db.agent.model = defaults.agent.model; // untouched old default -> Gemini 4 Live
  // The Roman-letter Tanglish greetings were read out in English: move untouched ones to Tamil script.
  const roman = { greetingInbound: 'Hello, Sequel Box-la irundhu Riya pesuren. Sollunga sir, eppadi help pannalaam?',
    greetingOutbound: 'Hello sir, naan Riya pesuren, Sequel Box-la irundhu. Ippo oru minute pesalaama?' };
  for (const [k, v] of Object.entries(roman)) if (db.agent[k] === v) db.agent[k] = defaults.agent[k];
  for (const [k, v] of Object.entries(old)) if (db.agent[k] === v) db.agent[k] = defaults.agent[k];
}

export const recordingDir = () => path.resolve(db.recording.folder || 'recordings');

export function save() {
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, FILE);
}
export const data = () => db;
export const uid = () => crypto.randomUUID().slice(0, 12);
export const digits = (n) => String(n || '').replace(/\D/g, '');

export function findContactByPhone(phone) {
  const d = digits(phone).slice(-10);
  if (!d) return null; // withheld or non-numeric caller ID
  return db.contacts.find((c) => digits(c.phone).slice(-10) === d) || null;
}

export function upsertContact(phone, fields = {}) {
  let c = findContactByPhone(phone);
  if (!c) {
    c = { id: uid(), name: '', phone: String(phone), email: '', company: '', status: 'new', interest: '', notes: '', doNotCall: false, followUpAt: '', createdAt: new Date().toISOString() };
    db.contacts.unshift(c);
  }
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && v !== '' && k !== 'id') c[k] = v;
  save();
  return c;
}
