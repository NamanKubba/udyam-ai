import { useEffect, useState } from 'react';
import { api, inr } from '../api.js';
import { go } from '../App.jsx';

const DOC = {
  gst: { en: 'GST certificate', hi: 'GST प्रमाणपत्र' },
  udyam: { en: 'Udyam certificate', hi: 'उद्यम प्रमाणपत्र' },
  id: { en: 'Authorised signatory ID', hi: 'हस्ताक्षरकर्ता ID' },
  address: { en: 'Address proof (utility bill)', hi: 'पते का प्रमाण (बिल)' },
};
const LABEL = {
  en: { rejected: 'KYC failed — fix documents', action_needed: 'KYC needs attention', pending: 'KYC pending', none: 'Awaiting KYC', kyc_verified: 'Awaiting payment', payment_authorised: 'Paid', installation_scheduled: 'Install scheduled', installed: 'Installed', activated: 'Activated' },
  hi: { rejected: 'KYC असफल — दस्तावेज़ ठीक करें', action_needed: 'KYC पर ध्यान दें', pending: 'KYC लंबित', none: 'KYC बाकी', kyc_verified: 'भुगतान बाकी', payment_authorised: 'भुगतान हुआ', installation_scheduled: 'इंस्टॉलेशन तय', installed: 'इंस्टॉल हुआ', activated: 'सक्रिय' },
};
const label = (m, lang) => { const L = LABEL[lang] || LABEL.en; return m.status === 'quote_accepted' ? L[m.kyc || 'none'] || L.none : L[m.status] || m.status; };
const fmt = (d, lang) => new Date(d).toLocaleDateString(lang === 'hi' ? 'hi-IN' : 'en-IN', { day: 'numeric', month: 'short' });

export default function Tracker({ t, lang, orderId }) {
  const [id, setId] = useState(orderId || '');
  const [o, setO] = useState(null);
  const [err, setErr] = useState('');

  const load = (x = id) => x && api.order(x.trim()).then((r) => { setO(r); setErr(''); }).catch(() => { setO(null); setErr(lang === 'hi' ? 'ऑर्डर नहीं मिला' : 'Order not found'); });
  useEffect(() => { if (orderId) { setId(orderId); load(orderId); } }, [orderId]);
  // live refresh so back-office updates show up without calling support
  useEffect(() => { if (!o) return; const h = setInterval(() => load(o.id), 5000); return () => clearInterval(h); }, [o?.id]);

  const [mine, setMine] = useState(null);
  useEffect(() => { api.myOrders().then((r) => setMine(r.orders)).catch(() => setMine([])); }, [o?.id, o?.status]);

  const cur = o ? o.timeline.findIndex((s) => s.key === o.status) : -1;

  return (
    <div className="tracker">
      <section className="card">
        <form className="row" onSubmit={(e) => { e.preventDefault(); go(`/track/${id.trim().toUpperCase()}`); load(); }}>
          <input value={id} onChange={(e) => setId(e.target.value)} placeholder="UD-2026-1042" aria-label={t.orderId} />
          <button className="primary">{t.findOrder}</button>
        </form>
        {err && <p className="errtxt">{err}</p>}
        {mine && mine.length > 0 && (
          <>
            <h4>{lang === 'hi' ? 'मेरे ऑर्डर' : 'My orders'}</h4>
            <ul className="mini">
              {mine.map((m) => (
                <li key={m.id}>
                  <a href={`#/track/${m.id}`}>{m.id}</a>
                  <span>{m.bundle} · {inr(m.monthly)}/mo</span>
                  <span className={`pill ${m.kyc || ''}`}>{label(m, lang)}</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {mine && !mine.length && <p className="note">{lang === 'hi' ? 'अभी कोई ऑर्डर नहीं।' : 'You have no orders yet.'}</p>}
      </section>
      {o && (
        <>
          <section className="card">
            <div className="row between">
              <div><small className="muted">{t.orderId}</small><h2>{o.id}</h2></div>
              <div className="eta"><small>{t.activation}</small><b>{fmt(o.expectedActivation, lang)}</b></div>
            </div>
            <p className="muted">{o.bundleName} · {inr(o.quote.monthly)}{t.perMonth} + GST {o.payment?.mode === 'TEST' ? `· payment ${o.payment.status} (test)` : ''}</p>
            <ol className="timeline">
              {o.timeline.map((s, i) => (
                <li key={s.key} className={i <= cur ? 'done' : i === cur + 1 ? 'next' : ''}>
                  <span className="dot">{i <= cur ? '✓' : ''}</span>
                  <div>
                    <b>{s[lang]}</b>
                    <small>{s.doneAt ? `${t.done} · ${fmt(s.doneAt, lang)}` : `${t.expected} · ${fmt(s.expected, lang)}`}</small>
                  </div>
                </li>
              ))}
            </ol>
            {o.status === 'quote_accepted' && o.kyc?.checkingSince && !o.kyc.decision?.startsWith('pend') && (
              <p className="pending-box">⏳ {lang === 'hi' ? 'आपके दस्तावेज़ों की जाँच चल रही है…' : 'Your documents are being checked…'}</p>
            )}
            {o.status === 'quote_accepted' && o.kyc?.decision === 'pending' && (
              <div className="pending-box">
                <b>⏳ {lang === 'hi' ? 'सत्यापन लंबित है' : 'Verification is pending'}</b>
                <p>{lang === 'hi' ? 'हमारी तरफ़ की समस्या से जाँच पूरी नहीं हुई — आपके दस्तावेज़ों में गड़बड़ी नहीं है। कृपया फिर से कोशिश करें। कोई भुगतान नहीं लिया गया।' : 'A problem on our side stopped the check — your documents are not the issue. Please try again. No payment has been taken.'}</p>
              </div>
            )}
            {o.status === 'quote_accepted' && o.kyc?.decision && !['verified', 'pending'].includes(o.kyc.decision) && (
              <div className="fix">
                <b>⚠ {lang === 'hi' ? 'ये दस्तावेज़ सत्यापित नहीं हुए:' : 'These documents were not verified:'}</b>
                <ul className="fix-list">
                  {Object.entries(o.kyc.docStatus || {}).filter(([, v]) => v !== 'pass').map(([slot]) => (
                    <li key={slot}><div><b>{DOC[slot]?.[lang] || slot}</b>
                      {(o.kyc.checks || []).filter((c) => c.doc === slot && c.status !== 'pass').map((c, i) => <small key={i}>{lang === 'hi' ? c.hi : c.en}</small>)}
                    </div></li>
                  ))}
                </ul>
              </div>
            )}
            {o.status === 'quote_accepted' && <button className="primary" onClick={() => go(`/kyc/${o.id}`)}>{o.kyc?.decision === 'pending' ? (lang === 'hi' ? 'फिर से कोशिश करें' : 'Try verification again') : o.kyc?.decision ? (lang === 'hi' ? 'दस्तावेज़ दोबारा अपलोड करें' : 'Upload documents again') : t.verifyTitle} →</button>}
          </section>
          <section className="card">
            <h4>{t.updates}</h4>
            <ul className="notes">
              {o.notifications.map((n, i) => (
                <li key={i}><span className={`pill ${n.channel === 'WhatsApp' ? 'wa' : ''}`}>{n.channel}</span>{n[lang]}<small>{new Date(n.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</small></li>
              ))}
            </ul>
            <p className="note">→ {o.contact?.phone}</p>
          </section>
        </>
      )}
    </div>
  );
}
