import { useEffect, useState } from 'react';
import { api, useApp, Page, Card, Field, Empty, Icon, Avatar, today } from '../lib.jsx';

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const plus = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
const time12 = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`; };
const dayName = (d, opts) => new Date(d + 'T00:00').toLocaleDateString('en-IN', opts);
const dayTitle = (d) => `${d === today() ? 'Today · ' : d === plus(1) ? 'Tomorrow · ' : ''}${dayName(d, { weekday: 'long', day: 'numeric', month: 'short' })}`;
const STATUS = { booked: ['Booked', 'contacted'], done: ['Done', 'ok'], no_show: ['No show', 'exhausted'], cancelled: ['Cancelled', 'bad'] };

// Pick a day, then a free time. Days with nothing free are greyed out.
function SlotPicker({ value, onChange }) {
  const { state } = useApp();
  const [days, setDays] = useState(null);
  useEffect(() => {
    let live = true;
    Promise.all(Array.from({ length: 14 }, (_, i) => plus(i)).map((date) => api('/slots?date=' + date).then((r) => ({ date, slots: r.slots }))))
      .then((list) => live && setDays(list)).catch(() => live && setDays([]));
    return () => { live = false; };
  }, [state.appointments, state.agent]);
  if (!days) return <p className="hint">Finding free times…</p>;
  const date = days.find((d) => d.date === value.date && d.slots.length)?.date || days.find((d) => d.slots.length)?.date;
  const slots = days.find((d) => d.date === date)?.slots || [];
  if (!date) return <p className="hint">No free time in the next 14 days. Check working days and hours on the AI agent page.</p>;
  return (
    <>
      <div className="daystrip">{days.map((d) => (
        <button type="button" key={d.date} disabled={!d.slots.length} className={d.date === date ? 'on' : ''} onClick={() => onChange({ date: d.date, time: '' })}>
          <small>{d.date === today() ? 'Today' : dayName(d.date, { weekday: 'short' })}</small><b>{dayName(d.date, { day: 'numeric' })}</b><small>{d.slots.length ? `${d.slots.length} free` : 'Full'}</small>
        </button>
      ))}</div>
      <div className="slots">{slots.map((t) => (
        <button type="button" key={t} className={value.date === date && value.time === t ? 'on' : ''} onClick={() => onChange({ date, time: t })}>{time12(t)}</button>
      ))}</div>
    </>
  );
}

const blank = { date: '', time: '', name: '', phone: '', service: '' };

export default function Appointments() {
  const { state, run, go } = useApp();
  const [tab, setTab] = useState('upcoming');
  const [form, setForm] = useState(null);
  const [moving, setMoving] = useState(null); // { id, date, time }
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    if (await run(() => api('/appointments', 'POST', form), 'Appointment booked')) { setForm(null); setTab('upcoming'); }
  };
  const patch = (id, body, ok) => run(() => api(`/appointments/${id}`, 'PATCH', body), ok);
  const move = async () => { if (await patch(moving.id, { date: moving.date, time: moving.time }, 'Appointment moved')) setMoving(null); };

  const now = `${today()}T${new Date().toTimeString().slice(0, 5)}`;
  const at = (a) => `${a.date}T${a.time}`;
  const booked = state.appointments.filter((a) => a.status === 'booked');
  const lists = {
    upcoming: booked.filter((a) => a.date >= today()),
    overdue: booked.filter((a) => a.date < today()),
    closed: state.appointments.filter((a) => a.status !== 'booked')
  };
  const list = [...lists[tab]].sort((a, b) => (tab === 'closed' ? at(b).localeCompare(at(a)) : at(a).localeCompare(at(b))));
  const days = [...new Set(list.map((a) => a.date))];
  const stats = [['Today', booked.filter((a) => a.date === today()).length, 'orange'], ['Tomorrow', booked.filter((a) => a.date === plus(1)).length, 'blue'], ['All upcoming', lists.upcoming.length, 'green'], ['Needs update', lists.overdue.length, 'pink']];

  return (
    <Page title="Appointments" hint="Booked by the agent or by you. Double booking is blocked." actions={<button className="primary" onClick={() => setForm(form ? null : { ...blank })}><Icon name="plus" size={16} /> New appointment</button>}>
      <div className="stats">{stats.map(([label, n, tone]) => <div className={'stat ' + tone} key={label}><b>{n}</b><span>{label}</span></div>)}</div>

      {form && (
        <Card title="New appointment">
          <form onSubmit={submit}>
            <h3>1. Choose a day and time</h3>
            <SlotPicker value={form} onChange={(v) => setForm({ ...form, ...v })} />
            <h3>2. Who is it for?</h3>
            <div className="grid">
              <Field label="Name"><input required value={form.name} onChange={set('name')} list="appt-names" /></Field>
              <Field label="Phone"><input value={form.phone} onChange={set('phone')} inputMode="tel" /></Field>
              <Field label="Service"><input value={form.service} onChange={set('service')} placeholder="Website, app, voice agent…" /></Field>
            </div>
            <datalist id="appt-names">{state.contacts.filter((x) => x.name).map((x) => <option key={x.id} value={x.name} />)}</datalist>
            <div className="row">
              <button className="primary" disabled={!form.time}>{form.time ? `Book ${dayName(form.date, { day: 'numeric', month: 'short' })}, ${time12(form.time)}` : 'Choose a time first'}</button>
              <button type="button" onClick={() => setForm(null)}>Close</button>
            </div>
          </form>
        </Card>
      )}

      <div className="pills tabs">{[['upcoming', 'Upcoming'], ['overdue', 'Needs update'], ['closed', 'History']].map(([id, label]) => <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label} ({lists[id].length})</button>)}</div>

      {days.map((d) => (
        <Card key={d} title={dayTitle(d)}>
          {list.filter((a) => a.date === d).map((a) => (
            <article className={'appt' + (a.status === 'booked' && at(a) < now ? ' late' : '')} key={a.id}>
              <div className="appt-time">{time12(a.time)}</div>
              <Avatar name={a.name || a.phone} />
              <div className="appt-info">
                <b>{a.name || 'Unnamed'}</b> <span className={'tag ' + STATUS[a.status][1]}>{STATUS[a.status][0]}</span>{a.source === 'agent' && <span className="tag">Booked by agent</span>}
                <small>{[a.service, a.phone].filter(Boolean).join(' · ')}</small>
                {a.notes && <small>{a.notes}</small>}
              </div>
              <div className="appt-actions">
                {a.phone && <button onClick={() => { sessionStorage.setItem('dial', a.phone); go('phone'); }}><Icon name="phone" size={16} /> Call</button>}
                {a.status === 'booked' ? <>
                  <button onClick={() => patch(a.id, { status: 'done' }, 'Marked done')}>Done</button>
                  <button onClick={() => patch(a.id, { status: 'no_show' }, 'Marked no show')}>No show</button>
                  <button onClick={() => setMoving(moving?.id === a.id ? null : { id: a.id, date: a.date, time: '' })}>Reschedule</button>
                  <button className="danger" onClick={() => confirm(`Cancel the appointment with ${a.name || a.phone}?`) && patch(a.id, { status: 'cancelled' }, 'Cancelled')}>Cancel</button>
                </> : <button onClick={() => setMoving(moving?.id === a.id ? null : { id: a.id, date: a.date, time: '' })}>Book again</button>}
              </div>
              {moving?.id === a.id && (
                <div className="appt-move">
                  <SlotPicker value={moving} onChange={(v) => setMoving({ ...moving, ...v })} />
                  <div className="row"><button className="primary" disabled={!moving.time} onClick={move}>Save new time</button><button onClick={() => setMoving(null)}>Close</button></div>
                </div>
              )}
            </article>
          ))}
        </Card>
      ))}
      {!days.length && <Empty>{tab === 'upcoming' ? 'No upcoming appointments.' : tab === 'overdue' ? 'Nothing waiting for an update.' : 'No history yet.'}</Empty>}
    </Page>
  );
}
