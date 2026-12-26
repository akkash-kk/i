import { useEffect, useState } from 'react';
import { api, useApp, Page, Card, Field, Empty, Icon, Avatar, STAGES, stageName, when } from '../lib.jsx';

const blank = { name: '', phone: '', email: '', company: '', status: 'new', interest: '', notes: '', followUpAt: '', doNotCall: false };

export function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (cell || row.length) { row.push(cell); rows.push(row); } row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = (rows.shift() || []).map((h) => h.trim().toLowerCase().replace(/^﻿/, ''));
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])));
}

export default function Contacts() {
  const { state, run, go, notify } = useApp();
  const take = () => { const v = sessionStorage.getItem('search') || ''; sessionStorage.removeItem('search'); return v; };
  const [q, setQ] = useState(take);
  useEffect(() => { const on = () => setQ(take()); addEventListener('crmsearch', on); return () => removeEventListener('crmsearch', on); }, []);
  const [view, setView] = useState('list');
  const [edit, setEdit] = useState(null);
  const list = state.contacts.filter((c) => `${c.name} ${c.phone} ${c.company} ${c.email}`.toLowerCase().includes(q.toLowerCase()));
  const set = (k) => (e) => setEdit({ ...edit, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async (e) => {
    e.preventDefault();
    if (await run(() => api(edit.id ? `/contacts/${edit.id}` : '/contacts', edit.id ? 'PATCH' : 'POST', edit), 'Contact saved')) setEdit(null);
  };
  const remove = async () => { if (confirm(`Delete ${edit.name || edit.phone}?`)) { await run(() => api(`/contacts/${edit.id}`, 'DELETE')); setEdit(null); } };
  const importCsv = async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    await run(async () => { const r = await api('/contacts/import', 'POST', { rows: parseCsv(await file.text()) }); notify(`${r.added} contacts imported`); });
  };
  const call = (c) => { sessionStorage.setItem('dial', c.phone); go('phone'); };
  const history = edit?.id ? state.calls.filter((c) => c.contactId === edit.id) : [];

  return (
    <Page title="Contacts" hint="Your CRM. The agent adds and updates these during calls." actions={<>
      <div className="pills">{['list', 'pipeline'].map((v) => <button key={v} className={view === v ? 'on' : ''} onClick={() => setView(v)}>{v === 'list' ? 'List' : 'Pipeline'}</button>)}</div>
      <label className="btn">Import CSV<input type="file" accept=".csv" hidden onChange={importCsv} /></label>
      <button className="primary" onClick={() => setEdit({ ...blank })}><Icon name="plus" size={16} /> New contact</button>
    </>}>
      <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, number or company" />
      {edit && (
        <Card title={edit.id ? 'Edit contact' : 'New contact'}>
          <form onSubmit={save}>
            <div className="grid">
              <Field label="Name"><input value={edit.name} onChange={set('name')} /></Field>
              <Field label="Phone"><input required value={edit.phone} onChange={set('phone')} /></Field>
              <Field label="Email"><input type="email" value={edit.email} onChange={set('email')} /></Field>
              <Field label="Company"><input value={edit.company} onChange={set('company')} /></Field>
              <Field label="Stage"><select value={edit.status} onChange={set('status')}>{STAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
              <Field label="Follow up on"><input type="datetime-local" value={edit.followUpAt} onChange={set('followUpAt')} /></Field>
            </div>
            <Field label="Interested in"><input value={edit.interest} onChange={set('interest')} /></Field>
            <Field label="Notes"><textarea rows="3" value={edit.notes} onChange={set('notes')} /></Field>
            <label className="check"><input type="checkbox" checked={edit.doNotCall} onChange={set('doNotCall')} /> Do not call</label>
            <div className="row">
              <button className="primary">Save contact</button>
              <button type="button" onClick={() => setEdit(null)}>Close</button>
              {edit.id && <button type="button" className="danger end" onClick={remove}>Delete</button>}
            </div>
          </form>
          {history.length > 0 && <><h3>Call history</h3>{history.slice(0, 5).map((c) => <div className="item" key={c.id}><div><b>{when(c.startedAt)}</b><small>{c.summary?.summary || c.endReason}</small></div></div>)}</>}
        </Card>
      )}
      {view === 'list' ? (
        <Card>
          {list.length > 0 && <div className="table-wrap"><table>
            <thead><tr><th>Name</th><th>Phone</th><th>Stage</th><th>Interest</th><th>Follow up</th><th /></tr></thead>
            <tbody>{list.map((c) => (
              <tr key={c.id}>
                <td><div className="who"><Avatar name={c.name || c.phone} size={38} /><div><button className="link" onClick={() => setEdit({ ...blank, ...c })}>{c.name || 'Unnamed'}</button><small>{c.company}</small></div></div></td>
                <td>{c.phone}{c.doNotCall && <span className="tag bad">Do not call</span>}</td>
                <td><span className={'tag ' + c.status}>{stageName(c.status)}</span></td>
                <td>{c.interest}</td>
                <td>{when(c.followUpAt)}</td>
                <td><button disabled={c.doNotCall || !!state.call} onClick={() => call(c)}>Call</button></td>
              </tr>
            ))}</tbody>
          </table></div>}
          {!list.length && <Empty>No contacts. Add one, or import a CSV with columns: name, phone, email, company, notes.</Empty>}
        </Card>
      ) : (
        <div className="board">{STAGES.map(([id, label]) => (
          <div className="column" key={id} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { const cid = e.dataTransfer.getData('text'); if (cid) run(() => api(`/contacts/${cid}`, 'PATCH', { status: id })); }}>
            <h3>{label} <span>{list.filter((c) => c.status === id).length}</span></h3>
            {list.filter((c) => c.status === id).map((c) => (
              <button className="lead" key={c.id} draggable onDragStart={(e) => e.dataTransfer.setData('text', c.id)} onClick={() => setEdit({ ...blank, ...c })}>
                <b>{c.name || c.phone}</b><small>{c.interest || c.company}</small>
              </button>
            ))}
          </div>
        ))}</div>
      )}
    </Page>
  );
}
