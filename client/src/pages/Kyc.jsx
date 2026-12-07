import { useEffect, useRef, useState } from 'react';
import { api, inr } from '../api.js';

const ICON = { pass: '✓', warn: '!', fail: '✕', pending: '•', redo: '↻' };
const FIX = {
  en: {
    title: (n) => `${n} document${n > 1 ? 's' : ''} could not be verified`,
    sub: 'Upload these again to continue. Documents that passed are kept for this visit.',
    reupload: 'Upload again', again: 'Verify again', needAll: 'Upload a new copy of every document marked ↻ to verify again.',
    redo: 'Needs a new upload', ready: 'New copy ready', attempt: (n) => `Attempt ${n}`,
    help: 'Still stuck? We have asked a person from our team to call you.',
    reload: 'For your privacy we do not keep documents after checking, so please upload all of them again.',
    pendTitle: 'Verification is pending',
    pendSub: 'We could not finish checking your documents because of a problem on our side — your documents are not the issue. No payment has been taken.',
    pendKept: 'Your documents are still selected, so you just need to try again.',
    pendReload: 'Please select your documents again and retry. For your privacy we do not keep them after a check.',
    pendTeam: 'This keeps happening — our team has been told and will call you if it is not fixed soon.',
    retrying: (n, m) => `Server busy — retrying automatically (${n}/${m})…`,
    retry: 'Try again', checking: 'Your documents are already being checked — refreshing…',
  },
  hi: {
    title: (n) => `${n} दस्तावेज़ सत्यापित नहीं हो सके`,
    sub: 'आगे बढ़ने के लिए इन्हें दोबारा अपलोड करें। सही दस्तावेज़ इस बार के लिए रखे गए हैं।',
    reupload: 'दोबारा अपलोड करें', again: 'फिर से जाँचें', needAll: 'फिर से जाँचने के लिए ↻ वाले हर दस्तावेज़ की नई कॉपी अपलोड करें।',
    redo: 'नई कॉपी चाहिए', ready: 'नई कॉपी तैयार', attempt: (n) => `प्रयास ${n}`,
    help: 'अब भी दिक्कत? हमारी टीम का कोई व्यक्ति आपको कॉल करेगा।',
    reload: 'आपकी गोपनीयता के लिए जाँच के बाद दस्तावेज़ नहीं रखे जाते, कृपया सभी दोबारा अपलोड करें।',
    pendTitle: 'सत्यापन लंबित है',
    pendSub: 'हमारी तरफ़ की समस्या के कारण जाँच पूरी नहीं हो सकी — आपके दस्तावेज़ों में कोई गड़बड़ी नहीं है। कोई भुगतान नहीं लिया गया।',
    pendKept: 'आपके दस्तावेज़ अभी भी चुने हुए हैं, बस फिर से कोशिश करें।',
    pendReload: 'कृपया दस्तावेज़ फिर से चुनें और कोशिश करें। गोपनीयता के लिए जाँच के बाद हम इन्हें नहीं रखते।',
    pendTeam: 'यह बार-बार हो रहा है — हमारी टीम को बता दिया गया है और ज़रूरत पड़ने पर वे आपको कॉल करेंगे।',
    retrying: (n, m) => `सर्वर व्यस्त — अपने आप फिर कोशिश (${n}/${m})…`,
    retry: 'फिर से कोशिश करें', checking: 'आपके दस्तावेज़ों की जाँच पहले से चल रही है — रीफ़्रेश हो रहा है…',
  },
};

export default function Kyc({ t, lang, orderId, onDone }) {
  const [order, setOrder] = useState(null);
  const [consent, setConsent] = useState(false);
  const [demo, setDemo] = useState({ applicants: [], slots: {} });
  const [docs, setDocs] = useState({}); // slot -> { file?, demo?, preview }
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [method, setMethod] = useState('upi');
  const [retryMsg, setRetryMsg] = useState('');
  const [redo, setRedo] = useState([]); // slots that failed and must be re-uploaded
  const fixRef = useRef(null);
  const inputs = useRef({});
  const f = FIX[lang] || FIX.en;
  const sampleOnly = import.meta.env.VITE_UDYAM_CLOUD === '1';

  useEffect(() => { if (orderId) api.order(orderId).then((o) => { setOrder(o); if (o.kyc?.decision) setRes({ ...o.kyc }); }).catch(() => setErr('Order not found')); }, [orderId]);
  useEffect(() => { api.kycDemo().then(setDemo); }, []);

  const slots = Object.entries(demo.slots || {});
  const pickDemo = (a) => {
    const d = {};
    for (const [slot, url] of Object.entries(a.docs)) if (url) d[slot] = { demo: url.split('/').pop(), preview: url };
    setDocs(d); setRes(null); setRedo([]);
  };
  const pickFile = (slot, f) => {
    if (!f) return;
    setDocs((d) => ({ ...d, [slot]: { file: f, preview: URL.createObjectURL(f) } }));
    setRes(null);
  };

  async function verify() {
    setBusy(true); setErr('');
    const form = new FormData();
    form.append('consent', String(consent));
    for (const [slot, d] of Object.entries(docs)) {
      if (d.file) form.append(slot, d.file);
      else if (d.demo) form.append(`demo_${slot}`, d.demo);
    }
    const MAX = 2, wait = (ms) => new Promise((r) => setTimeout(r, ms));
    // server-side failures (5xx / network / timeout) are retried automatically; document problems are not
    const systemIssue = (e) => !e.status || e.status >= 500 || e.data?.pending;
    try {
      let r;
      for (let i = 0; ; i++) {
        try { r = await api.kyc(orderId, form); break; }
        catch (e) {
          if (e.data?.checking) { setRetryMsg(f.checking); await wait(4000); setOrder(await api.order(orderId)); throw Object.assign(new Error(f.checking), { quiet: true }); }
          if (!systemIssue(e) || i >= MAX) throw e;
          setRetryMsg(f.retrying(i + 1, MAX));
          await wait(2000 * (i + 1));
        }
      }
      setRetryMsg('');
      setRes(r); setOrder(await api.order(orderId));
      const bad = Object.entries(r.docStatus || {}).filter(([, v]) => v !== 'pass').map(([k]) => k);
      setRedo(bad);
      if (bad.length) {
        // drop the rejected copies so the customer has to provide new ones
        setDocs((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !bad.includes(k))));
        setTimeout(() => fixRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
      }
    }
    catch (e) {
      setRetryMsg('');
      if (systemIssue(e)) {
        // keep the selected documents so the customer can simply retry
        setRes({ decision: 'pending', pendingReason: 'system', kept: true });
        api.order(orderId).then(setOrder).catch(() => {});
      } else if (!e.quiet) setErr(e.message);
    }
    finally { setBusy(false); }
  }

  async function pay() {
    setBusy(true);
    try { onDone(await api.pay(orderId, method)); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  }

  if (err && !order) return <section className="card"><p className="errtxt">{err}</p></section>;
  if (!order) return <section className="card"><p>…</p></section>;

  const verified = res?.decision === 'verified' || order.kyc?.decision === 'verified';
  const pending = !verified && res?.decision === 'pending';
  // problem documents from the latest check (also when coming back from the tracker)
  const problems = !verified && res ? Object.entries(res.docStatus || {}).filter(([, v]) => v !== 'pass').map(([k]) => k) : [];
  const fromEarlierVisit = problems.length > 0 && !redo.length; // page reloaded: no documents kept
  const mustRedo = fromEarlierVisit ? slots.map(([k]) => k) : redo;
  const st = (slot) => {
    if (mustRedo.includes(slot)) return docs[slot] ? 'pending' : 'redo';
    return res?.docStatus?.[slot] || 'pending';
  };
  const missingRedo = mustRedo.filter((k) => !docs[k]);
  const reasons = (slot) => (res?.checks || []).filter((c) => c.doc === slot && c.status !== 'pass');
  const openUpload = (slot) => { inputs.current[slot]?.closest('.doc')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); inputs.current[slot]?.click(); };

  return (
    <div className="kyc">
      {pending && (
        <section className="card pending-box">
          <h3>⏳ {f.pendTitle}</h3>
          <p>{f.pendSub}</p>
          <p className="note">{res.kept && Object.keys(docs).length ? f.pendKept : f.pendReload}</p>
          {(order.kyc?.systemErrors || 0) >= 2 && <p className="note">{f.pendTeam}</p>}
          <button className="primary" disabled={busy || !consent || !Object.keys(docs).length} onClick={verify}>{busy ? t.verifying : f.retry}</button>
        </section>
      )}
      {problems.length > 0 && (
        <section className="card fix" ref={fixRef}>
          <div className="row between"><h3>⚠ {f.title(problems.length)}</h3><span className="pill">{f.attempt(order.kyc?.attempts || 1)}</span></div>
          <p className="note">{fromEarlierVisit ? f.reload : f.sub}</p>
          <ul className="fix-list">
            {problems.map((slot) => (
              <li key={slot} className={docs[slot] ? 'ready' : ''}>
                <div>
                  <b>{demo.slots[slot]?.[lang] || slot}</b>
                  {reasons(slot).map((c, i) => <small key={i}>{lang === 'hi' ? c.hi : c.en}</small>)}
                </div>
                {docs[slot] ? <span className="pill verified">✓ {f.ready}</span>
                  : !sampleOnly && <button className="primary sm" disabled={!consent} onClick={() => openUpload(slot)}>{f.reupload}</button>}
              </li>
            ))}
          </ul>
          {(order.kyc?.attempts || 0) >= 2 && <p className="note">{f.help}</p>}
        </section>
      )}
      <section className="card">
        <div className="row between">
          <h2>{t.verifyTitle}</h2>
          <span className="pill">{t.orderId}: {order.id}</span>
        </div>
        <div className={`consent ${consent ? 'ok' : ''}`}>
          <b>{t.consentTitle}</b>
          <p>{t.consentText}</p>
          <label className="check"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} disabled={verified} /> {t.consentAgree}</label>
        </div>

        <fieldset disabled={!consent || verified} className="docs">
          <div className="demo-row">
            <small>{t.demoPick}:</small>
            {demo.applicants.map((a) => <button key={a.id} className="chip" onClick={() => pickDemo(a)}>{a.id}</button>)}
          </div>
          <div className="doc-grid">
            {slots.map(([slot, label]) => (
              <div key={slot} className={`doc ${st(slot)}`}>
                <div className="doc-top"><span className={`badge ${st(slot)}`}>{ICON[st(slot)]}</span><b>{label[lang]}</b></div>
                <div className="thumb">{docs[slot]?.preview ? <img src={docs[slot].preview} alt={label.en} /> : <span className="muted">—</span>}</div>
                {!sampleOnly && <label className="ghost sm upl">
                  {docs[slot] ? t.replace : t.upload}
                  <input ref={(el) => { inputs.current[slot] = el; }} type="file" accept="image/png,image/jpeg,image/webp" capture="environment" onChange={(e) => pickFile(slot, e.target.files[0])} hidden />
                </label>}
                <small className={`st-${st(slot)}`}>{st(slot) === 'redo' ? f.redo : mustRedo.includes(slot) ? f.ready : t[st(slot)]}</small>
              </div>
            ))}
          </div>
          {!verified && (
            <>
              {problems.length > 0 && missingRedo.length > 0 && <p className="note">{f.needAll}</p>}
              <button className="primary block" disabled={busy || !consent || !Object.keys(docs).length || missingRedo.length > 0} onClick={verify}>
                {busy ? (retryMsg || t.verifying) : problems.length || pending ? f.again : t.verify}
              </button>
              {retryMsg && <p className="note">{retryMsg}</p>}
            </>
          )}
        </fieldset>
        {err && <p className="errtxt">{err}</p>}
      </section>

      {res && !pending && res.checks && (
        <section className={`card result ${res.decision}`}>
          <h3>{t.decision[res.decision]}</h3>
          {res.summary?.businessName && (
            <dl className="kv small">
              <dt>Business</dt><dd>{res.summary.businessName}</dd>
              {res.summary.gstin && <><dt>GSTIN</dt><dd>{res.summary.gstin} {res.summary.gstStatus && <span className="pill">{res.summary.gstStatus}</span>}</dd></>}
              {res.summary.udyam && <><dt>Udyam</dt><dd>{res.summary.udyam}</dd></>}
              {res.summary.signatory && <><dt>Signatory</dt><dd>{res.summary.signatory}</dd></>}
            </dl>
          )}
          <ul className="checks">
            {[...res.checks].sort((a, b) => ({ fail: 0, warn: 1, pass: 2 }[a.status] - { fail: 0, warn: 1, pass: 2 }[b.status])).map((c, i) => (
              <li key={i} className={c.status}><span className={`badge ${c.status}`}>{ICON[c.status]}</span><span><small>{demo.slots[c.doc]?.[lang]}</small>{lang === 'hi' ? c.hi : c.en}</span></li>
            ))}
          </ul>
          {!verified && <p className="note">{t.noCharge}</p>}
        </section>
      )}

      {verified && (
        <section className="card pay">
          <h3>{t.payTitle}</h3>
          <p className="note">{t.payNote}</p>
          <div className="seg">
            {['upi', 'card', 'netbanking'].map((m) => <button key={m} className={method === m ? 'on' : ''} onClick={() => setMethod(m)}>{m.toUpperCase()}</button>)}
          </div>
          <dl className="kv">
            <dt>{t.setup}</dt><dd>{inr(order.quote.setup)}</dd>
            <dt>{t.monthlyTotal}</dt><dd>{inr(order.quote.monthlyWithGst)}</dd>
          </dl>
          <button className="primary block" disabled={busy} onClick={pay}>{t.payBtn} {inr(order.quote.setup + order.quote.monthlyWithGst)}</button>
        </section>
      )}
    </div>
  );
}
