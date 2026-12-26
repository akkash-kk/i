import { useEffect, useState } from 'react';
import { api, useApp, Page, Card, Field } from '../lib.jsx';

export default function Settings() {
  const { state, run, notify } = useApp();
  const [s, setS] = useState(state.sip);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setS({ ...s, [k]: e.target.value });
  const input = (k, label, props = {}, help) => <Field label={label} help={help}><input value={s[k] || ''} onChange={set(k)} {...props} /></Field>;
  const connect = async (e) => {
    e.preventDefault(); setBusy(true);
    if (await run(() => api('/sip', 'PUT', s), 'Registering…')) setS({ ...s, password: '' });
    setBusy(false);
  };
  const { sipStatus } = state;
  // Same values that work in MicroSIP for BSNL FTTH. Username and password stay yours.
  const bsnl = () => setS({ ...s, server: 'tn.ftthvoip.bsnl.in', domain: 'tn.ftthvoip.bsnl.in', proxy: '10.187.10.200', username: '914651243734', authUser: '914651243734', publicAddress: '', port: '', refresh: '300', localPort: '5060', rtpStart: '4000', rtpEnd: '4100' });
  const [rec, setRec] = useState({ enabled: state.recording.enabled, folder: state.recording.folder });
  const saveRec = (e) => { e.preventDefault(); run(() => api('/recording', 'PUT', rec), 'Saving…'); };
  const [router, setRouter] = useState({ username: state.router.username, password: '' });
  const saveRouter = async (e) => {
    e.preventDefault();
    if (await run(() => api('/router', 'PUT', router), 'Saved')) setRouter((r) => ({ ...r, password: '' }));
  };
  const [log, setLog] = useState('');
  useEffect(() => {
    let live = true;
    const load = () => api('/sip/trace').then((r) => live && setLog(r.trace)).catch(() => {});
    load();
    const t = setInterval(load, 2000);
    return () => { live = false; clearInterval(t); };
  }, []);
  return (
    <Page title="Phone line" hint="The same details you would type into MicroSIP.">
      <Card>
        <div className="status-line"><i className={'dot ' + sipStatus.state} /><b>{sipStatus.state}</b> {sipStatus.message}</div>
        <form onSubmit={connect}>
          <div className="grid">
            {input('server', 'SIP server', { required: true, placeholder: 'sip.yourprovider.com' })}
            {input('proxy', 'SIP proxy (optional)', { placeholder: '10.0.0.1' }, 'Same as MicroSIP "SIP Proxy"')}
            {input('port', 'Port', { placeholder: '5060', inputMode: 'numeric' })}
            {input('username', 'Username / extension', { required: true })}
            {input('password', 'Password', { type: 'password', placeholder: state.sip.hasPassword ? 'Saved. Leave blank to keep' : '', autoComplete: 'new-password' })}
            {input('authUser', 'Auth ID (optional)', {}, 'Only if different from username')}
            {input('domain', 'Domain (optional)', {}, 'Only if different from server')}
            {input('displayName', 'Caller name (optional)')}
            {input('publicAddress', 'Public address (optional)', { placeholder: 'Automatic' }, 'Leave empty, same as MicroSIP "Auto"')}
            {input('refresh', 'Register refresh, seconds', { placeholder: '300', inputMode: 'numeric' })}
            {input('localPort', 'Source port', { placeholder: 'Automatic', inputMode: 'numeric' }, 'MicroSIP "Source Port"')}
            {input('rtpStart', 'Audio (RTP) ports from', { inputMode: 'numeric' })}
            {input('rtpEnd', 'Audio (RTP) ports to', { inputMode: 'numeric' })}
          </div>
          <div className="row">
            <button className="primary" disabled={busy || !!state.call}>Save and connect</button>
            <button type="button" disabled={!!state.call} onClick={() => run(() => api('/sip/disconnect', 'POST', {}))}>Disconnect</button>
            <button type="button" className="end" onClick={bsnl}>Fill BSNL FTTH settings</button>
          </div>
        </form>
      </Card>
      <Card title="BSNL router auto fix">
        <p className="hint">Enter this once. When the app starts, or the router comes back after a power cut, it restarts the internet connection and corrects the call route if needed. It tries for about 5 minutes, then stops.</p>
        <form onSubmit={saveRouter}>
          <div className="grid">
            <Field label="Router username"><input value={router.username} onChange={(e) => setRouter({ ...router, username: e.target.value })} /></Field>
            <Field label="Router password"><input type="password" autoComplete="new-password" value={router.password} placeholder={state.router.hasPassword ? 'Saved. Leave blank to keep' : ''} onChange={(e) => setRouter({ ...router, password: e.target.value })} /></Field>
          </div>
          <div className="row">
            <button className="primary">Save</button>
            <button type="button" disabled={!state.router.hasPassword || state.router.busy} onClick={() => run(() => api('/router/fix', 'POST', {}), 'Checking…')}>{state.router.busy ? 'Checking…' : 'Fix now'}</button>
          </div>
        </form>
        <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{state.router.log.join('\n')}</pre>
      </Card>
      <Card title="Call recording">
        <form onSubmit={saveRec}>
          <label className="check"><input type="checkbox" checked={rec.enabled} onChange={(e) => setRec({ ...rec, enabled: e.target.checked })} /> Record every phone call</label>
          <Field label="Save recordings in folder" help={`Leave empty to use ${state.recording.dir}`}>
            <input value={rec.folder} onChange={(e) => setRec({ ...rec, folder: e.target.value })} placeholder="C:\Users\Akash\Desktop\Recordings" />
          </Field>
          <p className="hint">One stereo WAV file per call (caller on the left, agent on the right). Saved from the moment the call is answered. You can play each one in Call history. Tell callers that calls are recorded and follow the consent rules that apply to you. Browser test calls are not recorded.</p>
          <div className="row"><button className="primary">Save recording settings</button></div>
        </form>
      </Card>
      <Card title="Line log">
        <p className="hint">If a call fails, press Copy and send this log. It shows exactly what the phone server and the AI said. Passwords are never included.</p>
        <textarea readOnly rows={14} value={log || 'Nothing yet. Press "Save and connect" or make a call.'} style={{ fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 12, whiteSpace: 'pre' }} />
        <div className="row">
          <button type="button" onClick={() => navigator.clipboard.writeText(log).then(() => notify('Log copied'), () => notify('Could not copy. Select the text and copy it.', true))}>Copy</button>
          <button type="button" onClick={() => api('/sip/trace', 'DELETE').then(() => setLog(''))}>Clear</button>
        </div>
      </Card>
      <Card title="Works with">
        <ul>
          <li>SIP over UDP with G.711 (A-law or u-law) audio: most SIP trunks, Asterisk, FreePBX, 3CX-style PBX extensions.</li>
          <li>Not supported: TLS or SRTP-only accounts, WebRTC-only providers, a normal mobile SIM.</li>
          <li>Fully quit MicroSIP (also from the tray) while this is connected. With the same account, whichever registers last gets the incoming calls, and MicroSIP re-registers every 60 seconds.</li>
          <li>For business calls in India, use a licensed provider and follow TRAI rules on consent and DND.</li>
        </ul>
      </Card>
    </Page>
  );
}
