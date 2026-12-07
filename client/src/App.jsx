import { useEffect, useState } from 'react';
import { STR } from './i18n.js';
import Advisor from './pages/Advisor.jsx';
import AgentAdvisor from './pages/AgentAdvisor.jsx';
import Quote from './pages/Quote.jsx';
import Kyc from './pages/Kyc.jsx';
import Tracker from './pages/Tracker.jsx';
import Admin from './pages/Admin.jsx';
import Login from './pages/Login.jsx';
import { api, auth } from './api.js';

function useHash() {
  const [h, setH] = useState(window.location.hash.slice(1) || '/');
  useEffect(() => {
    const f = () => setH(window.location.hash.slice(1) || '/');
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return h;
}
export const go = (path) => { window.location.hash = path; window.scrollTo(0, 0); };

const load = (k, d) => { try { return JSON.parse(sessionStorage.getItem(k)) ?? d; } catch { return d; } };
const keep = (k, v) => { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };

export default function App() {
  const route = useHash();
  const [lang, setLang] = useState(() => load('lang', 'en'));
  const [rec, setRec] = useState(() => load('rec', null));
  const [order, setOrder] = useState(() => load('order', null));
  useEffect(() => keep('lang', lang), [lang]);
  useEffect(() => keep('rec', rec), [rec]);
  useEffect(() => keep('order', order), [order]);
  const t = STR[lang];
  // undefined = still checking the saved token, null = logged out
  const [user, setUser] = useState(() => (auth.token() ? undefined : null));
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  useEffect(() => { if (user === undefined) api.me().then((r) => setUser(r.user)).catch(() => setUser(null)); }, []);
  useEffect(() => { const f = () => setUser(null); window.addEventListener('udyam-logout', f); return () => window.removeEventListener('udyam-logout', f); }, []);
  // AI agent when the server has a Claude key; otherwise the offline advisor
  const [agentMode, setAgentMode] = useState(null);
  useEffect(() => { api.advisorMode().then((m) => setAgentMode(!!m.agent)).catch(() => setAgentMode(false)); }, []);
  const logout = async () => {
    setLogoutError('');
    if (user?.role === 'admin') {
      setLoggingOut(true);
      try {
        await api.logout();
      } catch (error) {
        if (error.status !== 401) {
          setLogoutError(lang === 'hi' ? 'लॉग आउट नहीं हो सका। फिर से कोशिश करें।' : 'Could not sign out. Please try again.');
          return false;
        }
      } finally {
        setLoggingOut(false);
      }
    }
    auth.set(null);
    setUser(null);
    setRec(null);
    setOrder(null);
    sessionStorage.removeItem('chat');
    sessionStorage.removeItem('agentchat');
    return true;
  };

  if (user === undefined) return <div className="login-wrap"><p className="muted">Loading…</p></div>;
  if (route.startsWith('/admin')) {
    if (user?.role !== 'admin') return <Login role="admin" lang={lang} onLogin={setUser} />;
    return <Admin user={user} loggingOut={loggingOut} logoutError={logoutError} onLogout={logout} />;
  }
  if (!user) return (
    <div className={`lang-${lang}`}>
      {import.meta.env.VITE_UDYAM_CLOUD === '1' && (
        <div className="hosted-demo-notice" role="note">
          Hosted demo. Use a test phone from 9999999900 to 9999999999 and choose sample documents during KYC.
        </div>
      )}
      <Login role="customer" lang={lang} onLogin={setUser} />
    </div>
  );

  const step = route.startsWith('/quote') ? 1 : route.startsWith('/kyc') ? 2 : route.startsWith('/track') ? 3 : 0;
  const reset = () => { setRec(null); setOrder(null); sessionStorage.removeItem('chat'); go('/'); };
  const advisor = agentMode
    ? <AgentAdvisor t={t} lang={lang} onDone={(r) => { setRec(r); go('/quote'); }} onReset={() => { setRec(null); setOrder(null); }} onFallback={() => setAgentMode(false)} />
    : <Advisor t={t} lang={lang} onDone={(r) => { setRec(r); go('/quote'); }} onReset={reset} />;

  return (
    <div className={`shell lang-${lang}`}>
      <header className="top">
        <div className="brand" onClick={() => go('/')}>
          <span className="logo">U</span>
          <div>
            <b>Udyam AI</b>
            <small>Accel Business</small>
          </div>
        </div>
        <div className="row">
        <span className="who">{user.name}{user.role === 'admin' ? ' (admin)' : ''}</span>
        <button className="ghost sm" onClick={() => go('/track')}>{lang === 'hi' ? 'मेरे ऑर्डर' : 'My orders'}</button>
        <button className="ghost sm" disabled={loggingOut} onClick={logout}>{lang === 'hi' ? 'लॉग आउट' : 'Log out'}</button>
        <div className="lang">
          <button className={lang === 'en' ? 'on' : ''} onClick={() => setLang('en')}>EN</button>
          <button className={lang === 'hi' ? 'on' : ''} onClick={() => setLang('hi')}>हिं</button>
        </div>
        </div>
      </header>
      {logoutError && <p className="errtxt" role="alert">{logoutError}</p>}
      <nav className="stepper">
        {t.steps.map((s, i) => (
          <div key={s} className={`st ${i < step ? 'done' : ''} ${i === step ? 'cur' : ''}`}>
            <span>{i < step ? '✓' : i + 1}</span>{s}
          </div>
        ))}
      </nav>
      <main>
        {step === 0 && (agentMode === null ? <section className="card"><p className="muted">…</p></section> : advisor)}
        {step === 1 && <Quote t={t} lang={lang} rec={rec} onOrder={(o) => { setOrder(o); go(`/kyc/${o.id}`); }} />}
        {step === 2 && <Kyc t={t} lang={lang} orderId={route.split('/')[2] || order?.id} onDone={(o) => { setOrder(o); go(`/track/${o.id}`); }} />}
        {step === 3 && <Tracker t={t} lang={lang} orderId={route.split('/')[2] || order?.id} />}
      </main>
      <footer className="foot">
        <a href="#/track">{t.track}</a> · {user.role === 'admin' && <><a href="#/admin">Back office</a> · </>} · <span>Prototype · synthetic data</span>
      </footer>
    </div>
  );
}
