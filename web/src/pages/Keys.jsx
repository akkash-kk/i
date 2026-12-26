import { useState } from 'react';
import { api, useApp, Page, Card, Field, Empty, when } from '../lib.jsx';

const LABEL = { ok: 'Ready', cooldown: 'Cooling down', exhausted: 'Limit reached', invalid: 'Invalid' };

export default function Keys() {
  const { state, run, notify } = useApp();
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const add = async (e) => {
    e.preventDefault();
    if (await run(() => api('/keys', 'POST', { label, key }), 'Key added')) { setLabel(''); setKey(''); }
  };
  const patch = (id, body) => run(() => api(`/keys/${id}`, 'PATCH', body));
  const test = (id) => run(async () => { const r = await api(`/keys/${id}/test`, 'POST', {}); notify(r.message, !r.ok); });
  return (
    <Page title="API keys" hint="Keys are tried from top to bottom. If one fails or hits its limit, the next one takes over, even during a call.">
      <div className="note">Google applies limits <b>per project, not per key</b>. Two keys from one project share the same limit, so a backup key only helps if it belongs to a separate project (for example a billing-enabled one). Follow Google's API terms.</div>
      <Card title="Add a key">
        <form onSubmit={add} className="grid">
          <Field label="Label"><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Main project" /></Field>
          <Field label="Gemini API key"><input type="password" required autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="From Google AI Studio" /></Field>
          <div className="align-end"><button className="primary">Add key</button></div>
        </form>
      </Card>
      <Card>
        {state.keys.map((k, i) => (
          <div className={'item' + (k.enabled ? '' : ' off')} key={k.id}>
            <div>
              <b>{i + 1}. {k.label} <span className={'tag ' + k.status}>{k.enabled ? LABEL[k.status] : 'Off'}</span></b>
              <small>{k.masked} · used {k.uses} times{k.until > Date.now() && ` · retry after ${when(new Date(k.until).toISOString())}`}</small>
              {k.lastError && <small className="due">{k.lastError}</small>}
            </div>
            <div className="row">
              <button disabled={!i} onClick={() => patch(k.id, { moveUp: true })} aria-label="Move up">↑</button>
              <button onClick={() => test(k.id)}>Test</button>
              <button onClick={() => patch(k.id, { reset: true })}>Reset</button>
              <button onClick={() => patch(k.id, { enabled: !k.enabled })}>{k.enabled ? 'Turn off' : 'Turn on'}</button>
              <button className="danger" onClick={() => confirm(`Remove ${k.label}?`) && run(() => api(`/keys/${k.id}`, 'DELETE'))}>Remove</button>
            </div>
          </div>
        ))}
        {!state.keys.length && <Empty>No keys yet. Create one at aistudio.google.com/apikey and add it above.</Empty>}
      </Card>
    </Page>
  );
}
