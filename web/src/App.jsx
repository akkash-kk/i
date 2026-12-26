import { useCallback, useEffect, useRef, useState } from 'react';
import { api, Ctx, Icon } from './lib.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Phone from './pages/Phone.jsx';
import Contacts from './pages/Contacts.jsx';
import Appointments from './pages/Appointments.jsx';
import Calls from './pages/Calls.jsx';
import AutoCall from './pages/AutoCall.jsx';
import Agent from './pages/Agent.jsx';
import Keys from './pages/Keys.jsx';
import Settings from './pages/Settings.jsx';

const PAGES = { dashboard: ['Dashboard', Dashboard, 'dashboard'], phone: ['Phone', Phone, 'phone'], autocall: ['Auto call', AutoCall, 'autocall'], contacts: ['Contacts', Contacts, 'contacts'], appointments: ['Appointments', Appointments, 'calendar'], calls: ['Call history', Calls, 'history'], agent: ['AI agent', Agent, 'agent'], keys: ['API keys', Keys, 'key'], settings: ['Phone line', Settings, 'line'] };

export default function App() {
  const [state, setState] = useState(null);
  const [page, setPage] = useState(() => location.hash.slice(1) || 'dashboard');
  const [toast, setToast] = useState(null);
  const [online, setOnline] = useState(true);
  const [q, setQ] = useState('');
  const timer = useRef();
  const searchRef = useRef();

  const notify = useCallback((message, bad) => {
    clearTimeout(timer.current);
    setToast({ message, bad });
    timer.current = setTimeout(() => setToast(null), 5000);
  }, []);
  const refresh = useCallback(() => api('/state').then((s) => { setState(s); setOnline(true); }).catch(() => setOnline(false)), []);
  // Run an action, show errors, refresh. Returns true on success.
  const run = useCallback(async (fn, ok) => {
    try { await fn(); if (ok) notify(ok); await refresh(); return true; }
    catch (e) { notify(e.message, true); await refresh(); return false; }
  }, [notify, refresh]);

  useEffect(() => {
    let ws, retry, closed = false;
    const connect = () => {
      refresh();
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/events`);
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.type === 'call') {
          setState((s) => s && { ...s, call: m.call, sipStatus: m.sip });
          if (!m.call) refresh();
        } else refresh();
      };
      ws.onclose = () => { if (!closed) { setOnline(false); retry = setTimeout(connect, 2000); } };
    };
    connect();
    const onHash = () => setPage(location.hash.slice(1) || 'dashboard');
    addEventListener('hashchange', onHash);
    const onKey = (e) => {
      if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) { e.preventDefault(); searchRef.current?.focus(); }
    };
    addEventListener('keydown', onKey);
    return () => { closed = true; clearTimeout(retry); ws.close(); removeEventListener('hashchange', onHash); removeEventListener('keydown', onKey); };
  }, [refresh]);

  if (!state) return <div className="boot">{online ? 'Loading…' : 'Cannot reach the server. Is it running?'}</div>;
  const [title, Current] = PAGES[PAGES[page] ? page : 'dashboard'];
  const go = (p) => { location.hash = p; };
  const { sipStatus, call } = state;
  const search = (e) => {
    e.preventDefault();
    if (!q.trim()) return;
    sessionStorage.setItem('search', q.trim());
    dispatchEvent(new Event('crmsearch'));
    setQ(''); searchRef.current?.blur(); go('contacts');
  };

  return (
    <Ctx.Provider value={{ state, run, notify, refresh, go }}>
      <div className="shell">
        <aside>
          <div className="brand"><span className="logo">A</span> AgentCall</div>
          <nav>
            {Object.entries(PAGES).map(([id, [label, , icon]]) => (
              <a key={id} href={'#' + id} className={page === id || (!PAGES[page] && id === 'dashboard') ? 'active' : ''}><Icon name={icon} size={24} />{label}</a>
            ))}
          </nav>
          <div className="line-state"><i className={'dot ' + sipStatus.state} />
            <div>{sipStatus.state === 'registered' ? 'Line connected' : sipStatus.state === 'connecting' ? 'Connecting…' : sipStatus.state === 'error' ? 'Line error' : 'Line offline'}
              <small>{sipStatus.message}</small></div>
          </div>
        </aside>
        <div className="content">
          <header className="topbar">
            <h1>{title}</h1>
            <form className="search" onSubmit={search} role="search">
              <Icon name="search" size={22} />
              <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search contacts" aria-label="Search contacts" />
              <kbd>/</kbd>
            </form>
            <button className="icon-btn" onClick={() => go('phone')} aria-label="Open phone"><Icon name="phone" size={22} /></button>
          </header>
          <main>
            {!online && <div className="banner bad">Server disconnected. Trying again…</div>}
            {call && page !== 'phone' && (
              <button className={'banner call ' + call.status} onClick={() => go('phone')}>
                {call.status === 'ringing' && call.direction === 'inbound' ? 'Incoming call' : 'Call in progress'} · {call.name || call.number} — open
              </button>
            )}
            <Current />
          </main>
        </div>
      </div>
      {toast && <div className={'toast' + (toast.bad ? ' bad' : '')} role="status">{toast.message}</div>}
    </Ctx.Provider>
  );
}
