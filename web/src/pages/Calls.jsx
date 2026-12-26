import { useState } from 'react';
import { useApp, Page, Card, Empty, Transcript, when, clock } from '../lib.jsx';

export default function Calls() {
  const { state } = useApp();
  const [open, setOpen] = useState(null);
  return (
    <Page title="Call history" hint="Transcript and AI summary for every phone call.">
      {state.calls.map((c) => (
        <Card key={c.id}>
          <button className="call-row" onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>
            <div><b>{c.direction === 'inbound' ? '↙' : '↗'} {c.name || c.number}</b><small>{c.summary?.summary || (c.answered ? c.endReason : `Not answered: ${c.endReason}`)}</small></div>
            <span>{c.summary?.sentiment && <i className={'tag ' + c.summary.sentiment}>{c.summary.sentiment}</i>} {when(c.startedAt)} · {clock(c.duration)}</span>
          </button>
          {open === c.id && (
            <>
              {c.summary && <p><b>Outcome:</b> {c.summary.outcome}<br /><b>Next step:</b> {c.summary.nextStep}</p>}
              {c.recordingFile && <audio controls preload="none" src={`/api/calls/${c.id}/recording`} style={{ width: '100%', margin: '8px 0' }} />}
              {c.recordingFile && <small className="hint">Saved as {c.recordingFile} · <a href={`/api/calls/${c.id}/recording`} download>Download</a></small>}
              {c.events.length > 0 && <div className="events">{c.events.map((e, i) => <span key={i}>{e}</span>)}</div>}
              {c.transcript.length ? <Transcript items={c.transcript} /> : <Empty>No conversation recorded.</Empty>}
            </>
          )}
        </Card>
      ))}
      {!state.calls.length && <Empty>No calls yet.</Empty>}
    </Page>
  );
}
