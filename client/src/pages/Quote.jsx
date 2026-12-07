import { useEffect, useMemo, useState } from 'react';
import { api, inr } from '../api.js';
import { go } from '../App.jsx';

const QTY_UNITS = ['per user', 'per device', 'per camera', 'per line', 'per site', 'per counter', 'per channel', 'per vehicle'];

export default function Quote({ t, lang, rec, onOrder }) {
  const [items, setItems] = useState(rec?.items || []);
  const [q, setQ] = useState(rec?.quote || null);
  const [errors, setErrors] = useState([]);
  const [contact, setContact] = useState({ name: '', phone: '' });
  const [busy, setBusy] = useState(false);
  const [cat, setCat] = useState({});

  useEffect(() => { api.health(); fetch('/api/catalogue').then((r) => r.json()).then((c) => setCat(Object.fromEntries(c.catalogue.map((p) => [p.id, p])))); }, []);
  useEffect(() => {
    if (!rec) return;
    const h = setTimeout(() => api.quote(rec.profile, items).then((r) => { setQ(r.quote); setErrors(r.errors); }), 120);
    return () => clearTimeout(h);
  }, [items, rec]);

  const groups = useMemo(() => ({
    base: items.filter((i) => i.kind !== 'optional'),
    optional: items.filter((i) => i.kind === 'optional'),
  }), [items]);

  if (!rec) return <section className="card"><p>{lang === 'hi' ? 'पहले सलाहकार से बात करें।' : 'Start with the advisor first.'}</p><button className="primary" onClick={() => go('/')}>← {t.steps[0]}</button></section>;

  const set = (id, patch) => setItems((xs) => xs.map((x) => (x.productId === id ? { ...x, ...patch } : x)));
  const err = (id) => errors.find((e) => e.productId === id);
  const phoneOk = /^[6-9]\d{9}$/.test(contact.phone);

  async function accept() {
    setBusy(true);
    try { onOrder(await api.createOrder(rec.profile, items, contact, lang)); }
    catch (e) { setErrors(e.data?.errors || [{ reason: { en: e.message, hi: e.message } }]); }
    finally { setBusy(false); }
  }

  const Row = ({ i }) => {
    const p = cat[i.productId];
    const line = q?.lines.find((l) => l.productId === i.productId);
    const unit = p?.priceMin ?? line?.unitPrice;
    const adjustable = p && QTY_UNITS.includes(p.unit);
    const e = err(i.productId);
    return (
      <li className={`qrow ${i.selected ? 'sel' : ''} ${e && i.selected ? 'bad' : ''}`}>
        <label className="tog">
          <input type="checkbox" checked={i.selected} onChange={(ev) => set(i.productId, { selected: ev.target.checked })} />
          <span />
        </label>
        <div className="qinfo">
          <b>{p?.name || i.productId}</b>
          <small>{p?.description}</small>
          <small className="muted">{inr(unit)} {p?.unit}{p?.setup ? ` · ${t.setup.toLowerCase()} ${inr(p.setup)}` : ''}{p?.installDays ? ` · ${p.installDays} ${p.installDays === 1 ? t.day : t.days}` : ''}</small>
          {e && i.selected && <small className="errtxt">⚠ {e.reason[lang]}</small>}
        </div>
        <div className="qright">
          {adjustable && i.selected ? (
            <div className="qty">
              <button onClick={() => set(i.productId, { qty: Math.max(1, i.qty - 1) })}>−</button>
              <span>{i.qty}</span>
              <button onClick={() => set(i.productId, { qty: Math.min(200, i.qty + 1) })}>+</button>
            </div>
          ) : i.qty > 1 ? <span className="muted">× {i.qty}</span> : null}
          <b className="amt">{i.selected ? inr((unit || 0) * i.qty) : <span className="muted">+{inr((unit || 0) * i.qty)}</span>}</b>
        </div>
      </li>
    );
  };

  return (
    <div className="quote-grid">
      <section className="card">
        <span className="pill">{rec.segmentName}</span>
        <h2>{t.yourQuote}: {lang === 'hi' ? rec.bundleNameHi : rec.bundleName}</h2>
        <h4>{t.included}</h4>
        <ul className="qlist">{groups.base.map((i) => <Row key={i.productId} i={i} />)}</ul>
        {groups.optional.length > 0 && <><h4>{t.addons}</h4><ul className="qlist">{groups.optional.map((i) => <Row key={i.productId} i={i} />)}</ul></>}
        {rec.excluded.length > 0 && (
          <><h4>{t.notAvailable}</h4>
            <ul className="excl">{rec.excluded.map((x) => <li key={x.productId}>✕ {x.reason[lang]}</li>)}</ul></>
        )}
        {errors.filter((e) => !e.productId).map((e, k) => <p key={k} className="errtxt">⚠ {e.reason[lang]}</p>)}
      </section>
      <aside className="card sticky">
        <div className="total">
          <small>{t.monthly}</small>
          <div className="big">{inr(q?.monthly)}<small>{t.perMonth}</small></div>
        </div>
        <dl className="kv">
          <dt>{t.gst}</dt><dd>{inr(q?.gst)}</dd>
          <dt>{t.monthlyTotal}</dt><dd><b>{inr(q?.monthlyWithGst)}</b></dd>
          <dt>{t.setup}</dt><dd>{inr(q?.setup)}</dd>
          <dt>{t.contract}</dt><dd>{q?.contract} {t.months}</dd>
          <dt>{t.install}</dt><dd>{q?.installDays} {t.days}</dd>
        </dl>
        <p className="note">{t.priceNote}</p>
        <label className="field">{t.name}<input value={contact.name} onChange={(e) => setContact({ ...contact, name: e.target.value })} /></label>
        <label className="field">{t.phone}<input inputMode="numeric" maxLength={10} value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value.replace(/\D/g, '') })} placeholder="98XXXXXXXX" /></label>
        <button className="primary block" disabled={busy || errors.length > 0 || !contact.name.trim() || !phoneOk} onClick={accept}>{t.accept} →</button>
        <p className="note">{t.noCharge}</p>
      </aside>
    </div>
  );
}
