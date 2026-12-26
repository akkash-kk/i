import { useState } from 'react';
import { api, useApp, Page, Card, Field } from '../lib.jsx';

const VOICES = ['Kore', 'Aoede', 'Leda', 'Zephyr', 'Puck', 'Charon', 'Fenrir', 'Orus'];
const STYLES = [['tanglish', 'Chennai Tanglish (Tamil + English)'], ['tamil', 'Spoken Tamil'], ['hinglish', 'Hinglish'], ['english', 'English']];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function Agent() {
  const { state, run } = useApp();
  const [a, setA] = useState(state.agent);
  const set = (k) => (e) => setA({ ...a, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const day = (d) => setA({ ...a, workDays: a.workDays.includes(d) ? a.workDays.filter((x) => x !== d) : [...a.workDays, d].sort() });
  const save = (e) => { e.preventDefault(); run(() => api('/agent', 'PUT', a), 'Agent saved. It applies from the next call.'); };
  const text = (k, label, rows, placeholder, help) => (
    <Field label={label} help={help}>{rows ? <textarea rows={rows} value={a[k]} onChange={set(k)} placeholder={placeholder} /> : <input value={a[k]} onChange={set(k)} placeholder={placeholder} />}</Field>
  );

  return (
    <Page title="AI agent" hint="Who the agent is and what it knows about your business.">
      <form onSubmit={save}>
        <Card title="Character">
          <div className="grid">
            {text('agentName', 'Agent name')}
            <Field label="Voice"><select value={a.voice} onChange={set('voice')}>{VOICES.map((v) => <option key={v}>{v}</option>)}</select></Field>
          </div>
          {text('personality', 'Personality', 2)}
          <Field label="How the agent speaks" help="Chennai Tanglish = modern Chennai Tamil mixed with English, polite and casual.">
            <select value={a.speakStyle} onChange={set('speakStyle')}>{STYLES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select>
          </Field>
          {text('language', 'Extra language notes (optional)', 2, 'e.g. Say "Sequel Box" in English. Use more Tamil with older callers.')}
          {text('goal', 'Goal of each call', 3)}
          {text('greetingInbound', 'Greeting when someone calls you', 2)}
          {text('greetingOutbound', 'Greeting when the agent calls out', 2)}
        </Card>
        <Card title="Business details">
          {text('businessName', 'Business name')}
          {text('about', 'What you do', 4, 'Sequel Box is a … based in … We help … with …')}
          {text('services', 'Services you provide', 5, 'One service per line, with a short explanation')}
          {text('pricing', 'Pricing', 3, 'Only write prices the agent is allowed to say')}
          {text('faqs', 'Common questions and answers', 5, 'Q: Do you work outside India?\nA: …')}
        </Card>
        <Card title="Appointments and calls">
          <Field label="Working days"><div className="days">{DAYS.map((n, i) => <button type="button" key={n} className={a.workDays.includes(i) ? 'on' : ''} onClick={() => day(i)}>{n}</button>)}</div></Field>
          <div className="grid">
            <Field label="Opens"><input type="time" required value={a.openTime} onChange={set('openTime')} /></Field>
            <Field label="Closes"><input type="time" required value={a.closeTime} onChange={set('closeTime')} /></Field>
            <Field label="Appointment length (minutes)"><input type="number" min="5" max="240" value={a.slotMinutes} onChange={set('slotMinutes')} /></Field>
            <Field label="Longest call (minutes)"><input type="number" min="1" max="60" value={a.maxCallMinutes} onChange={set('maxCallMinutes')} /></Field>
            <Field label="Speak again after silence (seconds)" help="The agent carries on explaining, up to 3 times."><input type="number" min="4" max="30" value={a.silenceSeconds} onChange={set('silenceSeconds')} /></Field>
          </div>
          <label className="check"><input type="checkbox" checked={a.autoAnswer} onChange={set('autoAnswer')} /> Answer incoming calls automatically</label>
        </Card>
        <Card title="Model">
          <div className="grid">
            {text('model', 'Live voice model', 0, '', 'Default: gemini-4-live')}
            {text('summaryModel', 'Call summary model', 0, '', 'Default: gemini-flash-latest')}
          </div>
        </Card>
        <div className="sticky"><button className="primary">Save agent</button></div>
      </form>
    </Page>
  );
}
