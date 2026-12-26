import { useEffect, useRef, useState } from 'react';
import { api, useApp, Page, Card, Empty, Icon, Transcript, clock } from '../lib.jsx';
import { startTestCall } from '../audio.js';

let stopTest = null; // survives page switches during a test call

export default function Phone() {
  const { state, run, notify } = useApp();
  const { call, sipStatus, contacts } = state;
  const [number, setNumber] = useState(() => sessionStorage.getItem('dial') || '');
  const [busy, setBusy] = useState(false);
  const [, tick] = useState(0);
  const end = useRef();
  useEffect(() => { sessionStorage.removeItem('dial'); const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  useEffect(() => { end.current?.scrollTo({ top: end.current.scrollHeight }); }, [call?.transcript]);

  const dial = async () => { setBusy(true); await run(() => api('/call', 'POST', { number })); setBusy(false); };
  const test = async () => {
    setBusy(true);
    try { stopTest = await startTestCall({ onError: (m) => notify(m, true), onEnd: () => (stopTest = null) }); }
    catch (e) { notify('Microphone: ' + e.message, true); }
    setBusy(false);
  };
  const hangup = () => { stopTest?.(); run(() => api('/call/hangup', 'POST', {})); };
  const match = number.length > 2 ? contacts.filter((c) => c.phone.includes(number) || c.name.toLowerCase().includes(number.toLowerCase())).slice(0, 4) : [];
  const ringingIn = call?.direction === 'inbound' && call.status === 'ringing';
  const seconds = call?.answeredAt ? Math.max(0, Math.floor((Date.now() - new Date(call.answeredAt)) / 1000)) : 0;

  return (
    <Page title="Phone" hint="The AI agent does the talking. You watch the live transcript and can hang up at any time.">
      <div className="phone">
        <Card title="Dial">
          <input className="dial-input" value={number} onChange={(e) => setNumber(e.target.value)} placeholder="Number or name" aria-label="Number to call" onKeyDown={(e) => e.key === 'Enter' && !call && dial()} />
          {match.map((c) => <button key={c.id} className="suggest" onClick={() => setNumber(c.phone)}>{c.name || 'Unnamed'} <small>{c.phone}</small></button>)}
          <div className="keypad">{'123456789*0#'.split('').map((k) => <button key={k} onClick={() => setNumber((n) => n + k)}>{k}</button>)}</div>
          <div className="row">
            <button className="primary grow" disabled={!!call || busy || !number || sipStatus.state !== 'registered'} onClick={dial}>Call with agent</button>
            <button onClick={() => setNumber((n) => n.slice(0, -1))} aria-label="Delete digit">⌫</button>
          </div>
          {sipStatus.state !== 'registered' && <p className="hint">Connect the phone line to make real calls.</p>}
          <hr />
          <button className="grow" disabled={!!call || busy} onClick={test}><Icon name="mic" size={18} /> Test the agent with my microphone</button>
          <p className="hint">No phone line needed. You play the customer. Nothing is saved to the CRM.</p>
        </Card>
        <Card className="live">
          {!call && <Empty>No active call.</Empty>}
          {call && (
            <>
              <div className="live-head">
                <div>
                  <h2>{call.test ? 'Browser test' : call.name || call.number}</h2>
                  <small>{call.direction === 'inbound' ? 'Incoming' : 'Outgoing'} · {call.status}{call.answeredAt && ` · ${clock(seconds)}`} · {call.agentStatus}</small>
                </div>
                <div className="row">
                  {ringingIn && <button className="primary" onClick={() => run(() => api('/call/answer', 'POST', {}))}>Answer with agent</button>}
                  <button className="danger" onClick={hangup}>{ringingIn ? 'Reject' : 'Hang up'}</button>
                </div>
              </div>
              <div className="scroll" ref={end}>
                <Transcript items={call.transcript} />
                {!call.transcript.length && <Empty>Waiting for speech…</Empty>}
              </div>
              {call.events.length > 0 && <div className="events">{call.events.slice(-4).map((e, i) => <span key={i}>{e}</span>)}</div>}
            </>
          )}
        </Card>
      </div>
    </Page>
  );
}
