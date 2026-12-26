import { useEffect, useState } from 'react';
import { api, useApp, Page, Card, Field, Empty, Avatar, STAGES, stageName, clock, today } from '../lib.jsx';

const RESULT = { waiting: ['Waiting', ''], calling: ['Calling now', 'contacted'], done: ['Answered', 'ok'], no_answer: ['No answer', 'exhausted'], failed: ['Failed', 'bad'], skipped: ['Skipped', ''] };

export default function AutoCall() {
  const { state, run, go } = useApp();
  const c = state.campaign;
  const active = c && (c.status === 'running' || c.status === 'paused' || c.items.some((i) => i.status === 'calling'));
  const [fresh, setFresh] = useState(false);
  const [picked, setPicked] = useState(() => new Set());
  const [group, setGroup] = useState('all');
  const [q, setQ] = useState('');
  const [s, setS] = useState(state.autocall);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);

  const called = new Set(state.calls.map((x) => x.contactId));
  const groups = [
    ['all', 'Everyone', () => true],
    ['never', 'Never called', (x) => !called.has(x.id)],
    ['due', 'Follow-up due', (x) => x.followUpAt && x.followUpAt.slice(0, 10) <= today()],
    ...STAGES.filter(([id]) => id !== 'not_interested').map(([id, label]) => [id, label, (x) => x.status === id])
  ];
  const callable = state.contacts.filter((x) => !x.doNotCall);
  const inGroup = groups.find((g) => g[0] === group)[2];
  const shown = callable.filter((x) => inGroup(x) && `${x.name} ${x.phone} ${x.company}`.toLowerCase().includes(q.toLowerCase()));
  const chosen = callable.filter((x) => picked.has(x.id));
  const allShown = shown.length > 0 && shown.every((x) => picked.has(x.id));
  const toggle = (ids, on) => setPicked((old) => { const next = new Set(old); ids.forEach((id) => (on ? next.add(id) : next.delete(id))); return next; });
  const set = (k) => (e) => setS({ ...s, [k]: e.target.value });

  const start = async (e) => {
    e.preventDefault();
    if (!confirm(`Start calling ${chosen.length} contact(s)? The agent will ring them one by one.`)) return;
    if (await run(() => api('/autocall/start', 'POST', { ...s, contactIds: chosen.map((x) => x.id) }), 'Auto calling started')) { setPicked(new Set()); setFresh(false); }
  };
  const act = (name) => run(() => api('/autocall/' + name, 'POST', {}));

  if (active || (c && !fresh)) {
    const count = (st) => c.items.filter((i) => i.status === st).length;
    const tried = c.items.length - count('waiting') - count('calling');
    const current = c.items.find((i) => i.status === 'calling');
    const left = c.nextAt ? Math.max(0, Math.ceil((c.nextAt - Date.now()) / 1000)) : null;
    const headline = current ? `Calling ${current.name || current.phone}`
      : c.status === 'running' ? (left === null ? c.message || 'Getting ready' : left > 0 ? `Next call in ${clock(left)}` : 'Calling next')
      : c.status === 'paused' ? 'Paused' : c.status === 'stopped' ? 'Stopped' : 'Finished';
    return (
      <Page title="Auto call" hint={`Random gap of ${c.gapMin} to ${c.gapMax} seconds between calls, from ${c.from} to ${c.to}.`}>
        <Card className="run">
          <div className="card-head">
            <div><h2>{headline}</h2>{c.status !== 'running' && c.message && <p className="hint">{c.message}</p>}</div>
            <div className="row">
              {current && <button onClick={() => go('phone')}>Watch live</button>}
              {c.status === 'running' && <button onClick={() => act('pause')}>Pause</button>}
              {c.status === 'paused' && <button className="primary" onClick={() => act('resume')}>Resume</button>}
              {(c.status === 'running' || c.status === 'paused') && <button className="danger" onClick={() => confirm('Stop this list?') && act('stop')}>Stop</button>}
              {!active && <button className="primary" onClick={() => setFresh(true)}>New list</button>}
            </div>
          </div>
          <progress max={c.items.length} value={tried} aria-label="Progress" />
          <p className="hint">{tried} of {c.items.length} tried · {count('done')} answered · {count('no_answer')} no answer · {count('failed')} failed</p>
        </Card>
        <Card>
          {c.items.map((i) => (
            <div className="item" key={i.id}>
              <div className="who"><Avatar name={i.name || i.phone} size={38} /><div><b>{i.name || i.phone}</b><small>{[i.phone, i.duration ? `talked ${clock(i.duration)}` : i.note].filter(Boolean).join(' · ')}</small></div></div>
              <span className={'tag ' + RESULT[i.status][1]}>{RESULT[i.status][0]}</span>
            </div>
          ))}
        </Card>
      </Page>
    );
  }

  return (
    <Page title="Auto call" hint="Choose who to call. The agent rings them one by one with a random pause in between.">
      <form onSubmit={start}>
        <Card title="1. Who to call">
          <div className="chips">{groups.map(([id, label, test]) => <button type="button" key={id} className={group === id ? 'on' : ''} onClick={() => setGroup(id)}>{label} <span>{callable.filter(test).length}</span></button>)}</div>
          <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or number" />
          {shown.length > 0 ? <>
            <label className="check"><input type="checkbox" checked={allShown} onChange={(e) => toggle(shown.map((x) => x.id), e.target.checked)} /> Select all {shown.length} shown</label>
            <div className="scroll">{shown.map((x) => (
              <label className={'pick' + (picked.has(x.id) ? ' on' : '')} key={x.id}>
                <input type="checkbox" checked={picked.has(x.id)} onChange={(e) => toggle([x.id], e.target.checked)} />
                <Avatar name={x.name || x.phone} size={36} />
                <span><b>{x.name || 'Unnamed'}</b><small>{[x.phone, x.company].filter(Boolean).join(' · ')}</small></span>
                <span className={'tag ' + x.status}>{stageName(x.status)}</span>
              </label>
            ))}</div>
          </> : <Empty>No contacts here. <button type="button" className="link" onClick={() => go('contacts')}>Add or import contacts</button></Empty>}
        </Card>
        <Card title="2. Timing">
          <div className="grid">
            <Field label="Shortest gap (seconds)"><input type="number" required min="45" max="3600" value={s.gapMin} onChange={set('gapMin')} /></Field>
            <Field label="Longest gap (seconds)"><input type="number" required min="45" max="3600" value={s.gapMax} onChange={set('gapMax')} /></Field>
            <Field label="Call from"><input type="time" required min="09:00" max="21:00" value={s.from} onChange={set('from')} /></Field>
            <Field label="Call until"><input type="time" required min="09:00" max="21:00" value={s.to} onChange={set('to')} /></Field>
          </div>
          <p className="hint">Call only people who agreed to hear from you. TRAI rules on consent and Do Not Disturb apply to automated calls, whatever the gap.</p>
        </Card>
        <div className="sticky row">
          <button className="primary" disabled={!chosen.length || state.sipStatus.state !== 'registered'}>Start calling {chosen.length || ''} contact{chosen.length === 1 ? '' : 's'}</button>
          {state.sipStatus.state !== 'registered' && <span className="hint">Connect the phone line first.</span>}
          {c && <button type="button" onClick={() => setFresh(false)}>See last results</button>}
        </div>
      </form>
    </Page>
  );
}
