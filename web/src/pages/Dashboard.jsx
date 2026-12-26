import { useRef, useState } from 'react';
import { useApp, Page, Empty, Icon, Avatar, rel, when, today, stageName } from '../lib.jsx';

const DAY = 864e5;
const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const RANGES = [['today', 'Today'], ['yesterday', 'Yesterday'], ['weekly', 'Weekly'], ['monthly', 'Monthly']];

function bounds(range, picked) {
  const t0 = startOfDay(new Date());
  if (range === 'today') return [t0, new Date(+t0 + DAY)];
  if (range === 'yesterday') return [new Date(+t0 - DAY), t0];
  if (range === 'weekly') return [new Date(+t0 - 6 * DAY), new Date(+t0 + DAY)];
  if (range === 'monthly') return [new Date(+t0 - 29 * DAY), new Date(+t0 + DAY)];
  const d = startOfDay(new Date(picked + 'T00:00'));
  return [d, new Date(+d + DAY)];
}

function Gauge({ value, goal, setGoal }) {
  const [editing, setEditing] = useState(false);
  const pct = goal ? Math.min(100, Math.round((value / goal) * 100)) : 0;
  const N = 27, on = Math.round((pct / 100) * N), cx = 200, cy = 172;
  const pt = (deg, r) => [cx + Math.cos((deg * Math.PI) / 180) * r, cy - Math.sin((deg * Math.PI) / 180) * r];
  return (
    <div className="gauge">
      <svg viewBox="0 0 400 215" role="img" aria-label={`${value} of ${goal} appointments, ${pct} percent`}>
        {Array.from({ length: N }, (_, i) => {
          const deg = 190 - (200 * i) / (N - 1), [x1, y1] = pt(deg, 124), [x2, y2] = pt(deg, 160);
          return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} className={i < on ? 'on' : ''} />;
        })}
        <path d="M 112 172 A 88 88 0 0 1 288 172" className="arc" />
        {[0, 25, 50, 75, 100].map((p) => { const [x, y] = pt(190 - 2 * p, 104); return <text key={p} x={x} y={y + 5} textAnchor="middle">{p}</text>; })}
      </svg>
      <div className="gauge-center">
        <b>{value}</b>
        {editing
          ? <input autoFocus type="number" min="1" defaultValue={goal} aria-label="Monthly goal" onBlur={(e) => { setGoal(Math.max(1, +e.target.value || goal)); setEditing(false); }} onKeyDown={(e) => e.key === 'Enter' && e.target.blur()} />
          : <button className="link" onClick={() => setEditing(true)} title="Change monthly goal">Out of {goal}</button>}
      </div>
    </div>
  );
}

function DotRow({ label, counts, tone }) {
  const max = Math.max(1, ...counts), total = counts.reduce((a, b) => a + b, 0);
  const dots = [];
  counts.forEach((v, i) => {
    const x = 50 + i * 100;
    dots.push(<circle key={'m' + i} cx={x} cy="32" r={v ? 5 + 14 * (v / max) : 3.5} />);
    if (i < counts.length - 1) [[25, 2.8], [50, 4.2], [75, 2.8]].forEach(([dx, r]) => dots.push(<circle key={`s${i}-${dx}`} cx={x + dx} cy="32" r={r} />));
  });
  return (
    <div className="dots-row">
      <div><small>{label}</small><b>{total}</b></div>
      <svg viewBox="0 0 600 64" className={'dots ' + tone} aria-hidden="true">
        {counts.map((_, i) => <line key={i} x1={50 + i * 100} x2={50 + i * 100} y1="0" y2="64" />)}
        {dots}
      </svg>
    </div>
  );
}

export default function Dashboard() {
  const { state, go } = useApp();
  const { calls, contacts, appointments, keys, agent, sipStatus } = state;
  const [range, setRange] = useState('monthly');
  const [picked, setPicked] = useState(today());
  const [dir, setDir] = useState('all');
  const [goal, setGoalState] = useState(() => { try { return +localStorage.getItem('apptGoal') || 20; } catch { return 20; } });
  const dateRef = useRef();
  const setGoal = (n) => { setGoalState(n); try { localStorage.setItem('apptGoal', n); } catch { /* storage unavailable */ } };

  const [from, to] = bounds(range, picked);
  const inRange = (iso) => { const t = +new Date(iso); return t >= +from && t < +to; };
  const now = new Date(), t = today();
  const pc = calls.filter((c) => inRange(c.startedAt) && (dir === 'all' || c.direction === dir));
  const booked = appointments.filter((a) => a.status !== 'cancelled');
  const monthKey = now.getFullYear() * 12 + now.getMonth();
  const keyOf = (iso) => { const d = new Date(iso); return d.getFullYear() * 12 + d.getMonth(); };
  const monthBooked = booked.filter((a) => keyOf(a.createdAt) === monthKey).length;
  const followups = contacts.filter((c) => c.followUpAt && !c.doNotCall).sort((a, b) => a.followUpAt.localeCompare(b.followUpAt));
  const dueCount = followups.filter((c) => c.followUpAt.slice(0, 10) <= t).length;

  const stats = [
    ['contacts', 'New contacts', contacts.filter((c) => inRange(c.createdAt)).length, 'orange'],
    ['phone', 'Calls', pc.length, 'blue'],
    ['phoneCheck', 'Answered', pc.filter((c) => c.answered).length, 'green'],
    ['calendar', 'Appointments booked', booked.filter((a) => inRange(a.createdAt)).length, 'purple'],
    ['bell', 'Follow-ups due', dueCount, 'pink']
  ];

  const months = Array.from({ length: 6 }, (_, i) => { const d = new Date(now.getFullYear(), now.getMonth() - 5 + i, 1); return { key: d.getFullYear() * 12 + d.getMonth(), label: d.toLocaleDateString('en-US', { month: 'short' }) }; });
  const perMonth = (list, at) => months.map((m) => list.filter((x) => keyOf(x[at]) === m.key).length);

  const upcoming = appointments.filter((a) => a.status === 'booked' && a.date >= t).map((a) => ({ ...a, at: new Date(`${a.date}T${a.time || '00:00'}`) }))
    .filter((a) => +a.at > +now - 30 * 60000).sort((a, b) => a.at - b.at).slice(0, 4);
  const groupOf = (at) => {
    const mins = Math.round((at - now) / 60000);
    if (mins <= 0) return 'Happening now';
    if (mins <= 60) return `In ${mins} min`;
    const days = Math.round((startOfDay(at) - startOfDay(now)) / DAY);
    return days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : at.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' });
  };
  const todayCount = upcoming.filter((a) => a.date === t).length;
  const latest = [...contacts].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0, 5);

  const steps = [
    [keys.some((k) => k.enabled && k.status === 'ok'), 'Add a Gemini API key', 'keys'],
    [!!(agent.about && agent.services), 'Tell the agent about your business', 'agent'],
    [sipStatus.state === 'registered', 'Connect your SIP phone line', 'settings']
  ];

  return (
    <Page hint={`${agent.businessName} · ${now.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}`}>
      {steps.some((s) => !s[0]) && (
        <div className="card setup">
          <h2>Finish setup</h2>
          <ul className="steps">{steps.map(([done, label, page]) => (
            <li key={page} className={done ? 'done' : ''}><span><i className="check-dot">{done ? '✓' : ''}</i>{label}</span>{!done && <button onClick={() => go(page)}>Open</button>}</li>
          ))}</ul>
        </div>
      )}

      <div className="filters">
        <div className="pills" role="group" aria-label="Period">
          {RANGES.map(([id, label]) => <button key={id} className={range === id ? 'on' : ''} onClick={() => setRange(id)}>{label}</button>)}
          <button className={range === 'date' ? 'on' : ''} onClick={() => { setRange('date'); dateRef.current?.showPicker?.(); }}>
            <Icon name="calendar" size={20} />{range === 'date' ? new Date(picked + 'T00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : 'Select date'}
          </button>
          <input ref={dateRef} className="hidden-date" type="date" tabIndex={-1} value={picked} max={t} onChange={(e) => { if (e.target.value) { setPicked(e.target.value); setRange('date'); } }} aria-label="Pick a date" />
        </div>
        <div className="pills" role="group" aria-label="Call direction">
          {[['all', 'All calls'], ['inbound', 'Incoming'], ['outbound', 'Outgoing']].map(([id, label]) => <button key={id} className={dir === id ? 'on' : ''} onClick={() => setDir(id)}>{label}</button>)}
        </div>
      </div>

      <div className="stats">{stats.map(([icon, label, n, tone]) => (
        <div className={'stat ' + tone} key={label}><b>{n}</b><span><Icon name={icon} size={22} />{label}</span></div>
      ))}</div>

      <div className="dash-grid">
        <div className="card">
          <h2>Goals</h2>
          <Gauge value={monthBooked} goal={goal} setGoal={setGoal} />
          <p className="caption">Appointments booked this month</p>
        </div>
        <div className="card">
          <h2>Call activity</h2>
          <DotRow label="Incoming calls" tone="orange" counts={perMonth(calls.filter((c) => c.direction === 'inbound'), 'startedAt')} />
          <DotRow label="Outgoing calls" tone="purple" counts={perMonth(calls.filter((c) => c.direction !== 'inbound'), 'startedAt')} />
          <DotRow label="Booked by agent" tone="black" counts={perMonth(booked.filter((a) => a.source === 'agent'), 'createdAt')} />
          <div className="dots-axis">{months.map((m) => <span key={m.key}>{m.label}</span>)}</div>
        </div>

        <div className="card">
          <div className="card-head"><h2>Upcoming appointments</h2><span className={'cal-badge' + (todayCount ? ' today' : '')}><Icon name="calendar" size={30} /></span></div>
          {upcoming.map((a, i) => (
            <div key={a.id}>
              {(i === 0 || groupOf(a.at) !== groupOf(upcoming[i - 1].at)) && <p className="group">{groupOf(a.at)}</p>}
              <div className="pill-row">
                <span className="round-icon"><Icon name="calendar" size={24} /></span>
                <div><b>{a.name || a.phone}</b>{a.service && <small>{a.service}</small>}</div>
                <span className="when">{a.time}</span>
              </div>
            </div>
          ))}
          {!upcoming.length && <Empty>No appointments yet. The agent books them during calls.</Empty>}
        </div>
        <div className="card">
          <div className="card-head"><h2>Latest contacts</h2><button className="link big" onClick={() => go('contacts')}>See All</button></div>
          {latest.map((c) => (
            <div className="pill-row" key={c.id}>
              <Avatar name={c.name || c.phone} size={48} />
              <div><b>{c.name || c.phone}</b><small>{stageName(c.status)}</small></div>
              <span className="when">{rel(c.createdAt)}</span>
            </div>
          ))}
          {!latest.length && <Empty>No contacts yet. Add one or import a CSV.</Empty>}
        </div>

        <div className="card">
          <h2>Follow-ups due</h2>
          {followups.slice(0, 5).map((c) => (
            <div className="pill-row" key={c.id}>
              <Avatar name={c.name || c.phone} size={48} />
              <div><b>{c.name || c.phone}</b><small>{stageName(c.status)}</small></div>
              <span className={'when' + (c.followUpAt.slice(0, 10) <= t ? ' due' : '')}>{when(c.followUpAt)}</span>
            </div>
          ))}
          {!followups.length && <Empty>Nothing to follow up.</Empty>}
        </div>
        <div className="card">
          <div className="card-head"><h2>Recent calls</h2><button className="link big" onClick={() => go('calls')}>See All</button></div>
          {calls.slice(0, 5).map((c) => (
            <div className="pill-row" key={c.id}>
              <span className={'round-icon ' + (c.answered ? 'ok' : 'miss')}><Icon name={c.direction === 'inbound' ? 'inn' : 'out'} size={22} /></span>
              <div><b>{c.name || c.number}</b><small>{c.summary?.summary || c.endReason}</small></div>
              <span className="when">{rel(c.startedAt)}</span>
            </div>
          ))}
          {!calls.length && <Empty>No calls yet. Try a browser test call on the Phone page.</Empty>}
        </div>
      </div>
    </Page>
  );
}
