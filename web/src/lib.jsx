import { createContext, useContext } from 'react';

export const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

export async function api(url, method = 'GET', body) {
  const res = await fetch('/api' + url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `Request failed (${res.status})`);
  return out;
}

export const STAGES = [['new', 'New'], ['contacted', 'Contacted'], ['interested', 'Interested'], ['qualified', 'Qualified'], ['appointment', 'Appointment'], ['won', 'Won'], ['not_interested', 'Not interested']];
export const stageName = (s) => STAGES.find((x) => x[0] === s)?.[1] || s;
export const when = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
export const clock = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
export const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
export const rel = (iso) => {
  if (!iso) return '—';
  const m = Math.floor((Date.now() - new Date(iso)) / 60000);
  if (m < 1) return 'Just now';
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? 'Yesterday' : d < 7 ? `${d} days ago` : new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

const ICONS = {
  dashboard: <><rect x="3.5" y="3.5" width="7" height="7" rx="2.2" /><rect x="13.5" y="3.5" width="7" height="7" rx="2.2" /><rect x="3.5" y="13.5" width="7" height="7" rx="2.2" /><rect x="13.5" y="13.5" width="7" height="7" rx="2.2" /></>,
  phone: <path d="M5.2 4h3.3l1.6 4.1-2.1 1.4a11.2 11.2 0 0 0 5.5 5.5l1.4-2.1 4.1 1.6v3.3a2 2 0 0 1-2.1 2A15.5 15.5 0 0 1 3.2 6.1 2 2 0 0 1 5.2 4z" />,
  phoneCheck: <><path d="M5.2 4h3.3l1.6 4.1-2.1 1.4a11.2 11.2 0 0 0 5.5 5.5l1.4-2.1 4.1 1.6v3.3a2 2 0 0 1-2.1 2A15.5 15.5 0 0 1 3.2 6.1 2 2 0 0 1 5.2 4z" /><path d="m14 5.5 1.8 1.8 3.4-3.4" /></>,
  contacts: <><circle cx="9" cy="8" r="3.2" /><path d="M3.3 19.5c.5-3.2 2.8-5.2 5.7-5.2s5.2 2 5.7 5.2" /><circle cx="17.2" cy="9" r="2.3" /><path d="M16.2 14.4c2.5.2 4.2 1.9 4.6 4.6" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="15.5" rx="4.2" /><path d="M8 3v4M16 3v4M3.5 10.5h17" /><path d="m9.5 15.3 1.8 1.8 3.4-3.6" /></>,
  autocall: <><path d="M4.5 9a8 8 0 0 1 13.8-2.6L20 8.5M20 4v4.5h-4.5" /><path d="M19.5 15a8 8 0 0 1-13.8 2.6L4 15.5M4 20v-4.5h4.5" /></>,
  history: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  agent: <><path d="m11 3.5 1.9 5.4 5.4 1.9-5.4 1.9L11 18.1l-1.9-5.4-5.4-1.9 5.4-1.9z" /><path d="m18.5 15.5.8 2.1 2.1.8-2.1.8-.8 2.1-.8-2.1-2.1-.8 2.1-.8z" /></>,
  key: <><circle cx="8" cy="15.5" r="4" /><path d="m11 12.5 8.5-8.5M15.5 8l2.2 2.2M18 5.5l2 2" /></>,
  line: <><path d="M12 3 19.8 7.5v9L12 21l-7.8-4.5v-9z" /><path d="m9.3 15.7 5.4-7.4" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></>,
  bell: <><path d="M6 17V11a6 6 0 1 1 12 0v6l1.5 1.5h-15z" /><path d="M10 21h4" /></>,
  out: <path d="M7 17 17 7M9 7h8v8" />,
  inn: <path d="M17 7 7 17M7 9v8h8" />,
  plus: <path d="M12 5v14M5 12h14" />,
  mic: <><rect x="9" y="3.5" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" /></>
};
export const Icon = ({ name, size = 22 }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>
);

const TONES = [['#ffe0c2', '#c4570a'], ['#e7dcfb', '#6b3fb8'], ['#d2f1e0', '#157a4d'], ['#d6e9fb', '#1b62a8'], ['#fdd9e3', '#b42d58']];
export function Avatar({ name = '', size = 44 }) {
  const label = (name.match(/[A-Za-z0-9]/g) || ['?']);
  const text = name.trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() || '#';
  const [bg, fg] = TONES[(label.length + (label[0] || '?').charCodeAt(0)) % TONES.length];
  return <span className="avatar" style={{ width: size, height: size, background: bg, color: fg, fontSize: size * 0.36 }}>{text}</span>;
}

export function Page({ hint, actions, children }) {
  return (
    <section>
      {(hint || actions) && (
        <header className="page-head">
          <p className="hint">{hint}</p>
          <div className="row">{actions}</div>
        </header>
      )}
      {children}
    </section>
  );
}
export const Card = ({ title, children, className = '' }) => (
  <div className={'card ' + className}>{title && <h2>{title}</h2>}{children}</div>
);
export const Field = ({ label, help, children }) => (
  <label className="field"><span>{label}</span>{children}{help && <small>{help}</small>}</label>
);
export const Empty = ({ children }) => <p className="empty">{children}</p>;
export const Transcript = ({ items }) => (
  <div className="transcript">
    {items.map((t, i) => <div key={i} className={'bubble ' + t.role}><b>{t.role === 'agent' ? 'Agent' : 'Caller'}</b>{t.text}</div>)}
  </div>
);
