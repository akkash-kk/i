import { data, save, uid } from './store.js';

const pad = (n) => String(n).padStart(2, '0');
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function freeSlots(date, now = new Date()) {
  const a = data().agent;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  const day = new Date(date + 'T00:00:00');
  if (Number.isNaN(day.getTime()) || localDate(day) !== date || !a.workDays.includes(day.getDay())) return [];
  const step = Math.max(5, Number(a.slotMinutes) || 30);
  const taken = data().appointments.filter((x) => x.date === date && x.status !== 'cancelled').map((x) => toMin(x.time));
  const slots = [];
  for (let m = toMin(a.openTime); m + step <= toMin(a.closeTime); m += step) {
    const time = `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
    if (new Date(`${date}T${time}:00`) <= now) continue;
    if (taken.some((t) => Math.abs(t - m) < step)) continue;
    slots.push(time);
  }
  return slots;
}

export function book({ date, time, name, phone, service, notes, contactId, source }) {
  if (!freeSlots(date).includes(time)) {
    return { ok: false, error: 'That time is not available.', freeSlots: freeSlots(date).slice(0, 8) };
  }
  const appt = { id: uid(), date, time, name: name || '', phone: phone || '', service: service || '', notes: notes || '', contactId: contactId || null, status: 'booked', source: source || 'manual', createdAt: new Date().toISOString() };
  data().appointments.push(appt);
  save();
  return { ok: true, appointment: appt };
}
