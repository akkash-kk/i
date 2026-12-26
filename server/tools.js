// Functions the voice agent can call during a conversation. They write into the CRM.
import { data, save, upsertContact, findContactByPhone } from './store.js';
import { book, freeSlots } from './schedule.js';

const str = (description) => ({ type: 'STRING', description });
const fn = (name, description, properties = {}, required = []) => ({
  name, description, ...(Object.keys(properties).length ? { parameters: { type: 'OBJECT', properties, required } } : {})
});

export const declarations = [
  fn('check_availability', 'List free appointment times on a date.', { date: str('YYYY-MM-DD') }, ['date']),
  fn('book_appointment', 'Book a confirmed appointment.', { date: str('YYYY-MM-DD'), time: str('HH:MM, 24 hour'), name: str('Caller name'), service: str('Service discussed'), notes: str('Extra notes') }, ['date', 'time', 'name']),
  fn('save_lead', 'Save or update the caller in the CRM.', { name: str('Name'), email: str('Email'), company: str('Company'), interest: str('What they want'), status: { type: 'STRING', enum: ['new', 'interested', 'qualified', 'not_interested'] }, note: str('Short note') }),
  fn('schedule_followup', 'Set a reminder for the team to call back.', { date: str('YYYY-MM-DD'), time: str('HH:MM'), note: str('Why') }, ['date']),
  fn('do_not_call', 'The person asked not to be called again.'),
  fn('end_call', 'Hang up, after you have said goodbye.')
];

export function runTool(name, args = {}, ctx) {
  const phone = ctx.number;
  const contact = () => findContactByPhone(phone) || upsertContact(phone);
  if (!ctx.test && !/\d/.test(phone) && ['book_appointment', 'save_lead', 'schedule_followup'].includes(name)) return { ok: false, error: 'Caller number is hidden. Ask the team to take this up manually.' };
  const addNote = (c, note) => { if (note) c.notes = `${c.notes ? c.notes + '\n' : ''}${new Date().toLocaleDateString('en-IN')}: ${note}`; };
  switch (name) {
    case 'check_availability': {
      const slots = freeSlots(args.date);
      return { ok: true, date: args.date, freeSlots: slots.slice(0, 16), message: slots.length ? undefined : 'No free time on this day.' };
    }
    case 'book_appointment': {
      // Test calls never write into the real CRM.
      if (ctx.test) return freeSlots(args.date).includes(args.time) ? { ok: true, test: true } : { ok: false, error: 'Not available', freeSlots: freeSlots(args.date).slice(0, 8) };
      const c = upsertContact(phone, { name: args.name });
      const res = book({ ...args, phone, contactId: c.id, source: 'agent' });
      if (res.ok) { c.status = 'appointment'; save(); }
      return res;
    }
    case 'save_lead': {
      if (ctx.test) return { ok: true, test: true };
      const c = upsertContact(phone, { name: args.name, email: args.email, company: args.company, interest: args.interest, status: args.status });
      addNote(c, args.note); save();
      return { ok: true };
    }
    case 'schedule_followup': {
      if (ctx.test) return { ok: true, test: true };
      if (!/^\d{4}-\d{2}-\d{2}$/.test(args.date)) return { ok: false, error: 'Date must be YYYY-MM-DD' };
      const c = contact();
      c.followUpAt = `${args.date}T${/^\d{2}:\d{2}$/.test(args.time) ? args.time : data().agent.openTime}`;
      addNote(c, args.note && `Follow-up: ${args.note}`); save();
      return { ok: true };
    }
    case 'do_not_call': {
      if (!ctx.test) { const c = contact(); c.doNotCall = true; c.followUpAt = ''; save(); }
      return { ok: true };
    }
    case 'end_call':
      return ctx.endRequested();
    default:
      return { ok: false, error: 'Unknown tool' };
  }
}
