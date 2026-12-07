import { useEffect, useState } from 'react';
import { api, auth } from '../api.js';

const S = {
  en: {
    welcome: 'Welcome to Udyam AI', sub: 'Log in with your mobile number to get a recommendation, place an order and track it.',
    phone: '10-digit mobile number', getOtp: 'Send OTP', otp: 'Enter the 6-digit code', sentTo: 'Code sent to', change: 'Change',
    name: 'Your name (new account)', verify: 'Verify & continue', resend: 'Resend code', resendIn: 'Resend in',
    demo: 'Demo mode — no SMS is sent. Your code is',
    adminTitle: 'Back office login', adminSub: 'For sales, partner and operations staff.', username: 'Username', password: 'Password', login: 'Log in', customer: '← Customer login',
  },
  hi: {
    welcome: 'Udyam AI में आपका स्वागत है', sub: 'सलाह, ऑर्डर और ट्रैकिंग के लिए अपने मोबाइल नंबर से लॉग इन करें।',
    phone: '10 अंकों का मोबाइल नंबर', getOtp: 'OTP भेजें', otp: '6 अंकों का कोड डालें', sentTo: 'कोड भेजा गया', change: 'बदलें',
    name: 'आपका नाम (नया खाता)', verify: 'सत्यापित करें', resend: 'कोड दोबारा भेजें', resendIn: 'दोबारा भेजें',
    demo: 'डेमो मोड — SMS नहीं भेजा गया। आपका कोड है',
    adminTitle: 'बैक ऑफिस लॉग इन', adminSub: 'सेल्स, पार्टनर और ऑपरेशंस टीम के लिए।', username: 'यूज़रनेम', password: 'पासवर्ड', login: 'लॉग इन', customer: '← ग्राहक लॉग इन',
  },
};

export default function Login({ role = 'customer', lang = 'en', onLogin }) {
  const t = S[lang] || S.en;
  return (
    <div className="login-wrap">
      <div className="card login">
        <div className="brand"><span className="logo">U</span><div><b>Udyam AI</b><small>{role === 'admin' ? 'Back office' : 'Accel Business'}</small></div></div>
        {role === 'admin' ? <AdminForm t={t} onLogin={onLogin} /> : <OtpForm t={t} onLogin={onLogin} />}
        {role === 'admin' && <p className="note center"><a href="#/">{t.customer}</a></p>}
      </div>
    </div>
  );
}

function OtpForm({ t, onLogin }) {
  const [phone, setPhone] = useState('');
  const [sent, setSent] = useState(null); // { isNew, demoOtp }
  const [otp, setOtp] = useState('');
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  useEffect(() => { if (wait <= 0) return; const h = setTimeout(() => setWait(wait - 1), 1000); return () => clearTimeout(h); }, [wait]);

  const run = async (fn) => { setErr(''); setBusy(true); try { await fn(); } catch (x) { setErr(x.message); } finally { setBusy(false); } };
  const request = () => run(async () => { const r = await api.otpRequest(phone); setSent(r); setOtp(''); setWait(30); });
  const verify = () => run(async () => { const r = await api.otpVerify(phone, otp, name); auth.set(r.token); onLogin(r.user); });

  if (!sent) return (
    <form onSubmit={(e) => { e.preventDefault(); request(); }} className="login-form">
      <h2>{t.welcome}</h2>
      <p className="note">{t.sub}</p>
      <label>{t.phone}
        <div className="phone"><span>+91</span>
          <input value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))} inputMode="numeric" pattern="[6-9][0-9]{9}" maxLength={10} autoComplete="tel-national" required autoFocus />
        </div>
      </label>
      {err && <p className="errtxt">{err}</p>}
      <button className="primary block" disabled={busy || phone.length !== 10}>{busy ? '…' : t.getOtp}</button>
    </form>
  );

  return (
    <form onSubmit={(e) => { e.preventDefault(); verify(); }} className="login-form">
      <h2>{t.otp}</h2>
      <p className="note">{t.sentTo} +91 ••••••{phone.slice(-4)} · <a href="#" onClick={(e) => { e.preventDefault(); setSent(null); setErr(''); }}>{t.change}</a></p>
      {sent.demoOtp && <p className="why">{t.demo} <b>{sent.demoOtp}</b></p>}
      <input className="otp" value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="••••••" required autoFocus aria-label={t.otp} />
      {sent.isNew && <label>{t.name}<input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required /></label>}
      {err && <p className="errtxt">{err}</p>}
      <button className="primary block" disabled={busy || otp.length !== 6}>{busy ? '…' : t.verify}</button>
      <button type="button" className="link" disabled={wait > 0 || busy} onClick={request}>{wait > 0 ? `${t.resendIn} ${wait}s` : t.resend}</button>
    </form>
  );
}

function AdminForm({ t, onLogin }) {
  const [f, setF] = useState({ login: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { const r = await api.login('admin', f.login, f.password); auth.set(r.token); onLogin(r.user); }
    catch (x) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="login-form">
      <h2>{t.adminTitle}</h2>
      <p className="note">{t.adminSub}</p>
      <label>{t.username}<input value={f.login} onChange={(e) => setF({ ...f, login: e.target.value })} autoComplete="username" required /></label>
      <label>{t.password}<input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="current-password" required /></label>
      {err && <p className="errtxt">{err}</p>}
      <button className="primary block" disabled={busy}>{busy ? '…' : t.login}</button>
    </form>
  );
}
