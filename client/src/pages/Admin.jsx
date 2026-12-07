import { useEffect, useState } from 'react';
import { api, inr } from '../api.js';

const TARGETS = { conversion: '≈15%', avgDays: '≤6', chases: '≤1', cac: '≈₹7,250', churn: '≤12%' };
const STATUS = { quote_accepted: 'Awaiting KYC', kyc_verified: 'Awaiting payment', payment_authorised: 'Paid', installation_scheduled: 'Install scheduled', installed: 'Installed', activated: 'Activated' };

export default function Admin({ user, loggingOut, logoutError, onLogout }) {
  const [d, setD] = useState(null);
  const [p, setP] = useState(null);
  const [tab, setTab] = useState('orders');
  const refresh = () => api.overview().then(setD);
  useEffect(() => { refresh(); api.propensity().then(setP); const h = setInterval(refresh, 5000); return () => clearInterval(h); }, []);
  if (!d) return <div className="admin"><p>Loading…</p></div>;
  const b = d.baseline;
  const max = b.funnel[0].count;
  const addr = b.drops.filter((x) => x.addressable).reduce((s, x) => s + x.count, 0);
  const totalDrops = b.drops.reduce((s, x) => s + x.count, 0);

  return (
    <div className="admin">
      <header className="admin-top">
        <div className="brand"><span className="logo">U</span><div><b>Udyam AI · Back office</b><small>Sales, partners and operations</small></div></div>
        <div className="row"><a className="ghost sm" href="#/">← Customer app</a><button className="ghost sm" onClick={() => api.reset().then(refresh)}>Reset demo</button><span className="who">{user?.name}</span><button className="ghost sm" disabled={loggingOut} onClick={onLogout}>Log out</button></div>
      </header>
      {logoutError && <p className="errtxt" role="alert">{logoutError}</p>}

      <div className="kpis">
        <Kpi label="Lead → activation" v={`${b.conversion}%`} target={TARGETS.conversion} />
        <Kpi label="Days to activate" v={b.avgDays} target={TARGETS.avgDays} />
        <Kpi label="Status chases / customer" v={b.chases} target={TARGETS.chases} />
        <Kpi label="Cost per activated customer" v={inr(b.cac)} target={TARGETS.cac} />
        <Kpi label="6-month churn" v={`${b.churn}%`} target={TARGETS.churn} />
      </div>

      <div className="admin-grid">
        <section className="card">
          <h4>Baseline funnel · smb_leads.csv (Apr–Jun 2026)</h4>
          <div className="funnel">
            {b.funnel.map((f, i) => (
              <div key={f.stage} className="frow">
                <span>{f.stage}</span>
                <div className="bar"><i style={{ width: `${(f.count / max) * 100}%` }} /></div>
                <b>{f.count.toLocaleString('en-IN')}</b>
                <small>{i ? `${Math.round((f.count / b.funnel[i - 1].count) * 100)}%` : ''}</small>
              </div>
            ))}
          </div>
          <h4>Live prototype funnel</h4>
          <div className="live">
            {Object.entries(d.live).map(([k, v]) => <div key={k}><b>{v}</b><small>{k.replace(/([A-Z])/g, ' $1').toLowerCase()}</small></div>)}
          </div>
        </section>
        <section className="card">
          <h4>Segments</h4>
          <table>
            <thead><tr><th>Segment</th><th>Leads</th><th>Convert</th><th>6-mo churn</th></tr></thead>
            <tbody>{b.segments.map((s) => <tr key={s.segment}><td>{s.segment}</td><td>{s.leads}</td><td>{s.conversion}%</td><td>{s.churn}%</td></tr>)}</tbody>
          </table>
          <h4>Why leads drop · {Math.round((addr / totalDrops) * 100)}% addressable by self-service</h4>
          <ul className="drops">
            {b.drops.slice(0, 12).map((x) => <li key={x.reason} className={x.addressable ? 'a' : ''}><span>{x.reason}</span><b>{x.count}</b></li>)}
          </ul>
        </section>
      </div>

      <section className="card">
        <div className="tabs">
          {[['orders', `Orders (${d.orders.length})`], ['handoffs', `Escalations (${d.handoffs.filter((h) => h.status === 'open').length})`], ['propensity', 'Who to call'], ['audit', 'Audit log']].map(([k, l]) => (
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>
        {tab === 'orders' && (
          <table>
            <thead><tr><th>Order</th><th>Business</th><th>Bundle</th><th>Monthly</th><th>KYC</th><th>Status</th><th>ETA</th><th /></tr></thead>
            <tbody>{d.orders.map((o) => (
              <tr key={o.id}>
                <td><a href={`#/track/${o.id}`}>{o.id}</a></td><td>{o.business}</td><td>{o.bundle}</td><td>{inr(o.monthly)}</td>
                <td><span className={`pill ${o.kyc || ''}`}>{o.kyc || '—'}</span></td><td>{STATUS[o.status]}</td><td>{o.expectedActivation}</td>
                <td>{['payment_authorised', 'installation_scheduled', 'installed'].includes(o.status) && <button className="ghost sm" onClick={() => api.advance(o.id).then(refresh)}>Advance ›</button>}</td>
              </tr>
            ))}{!d.orders.length && <tr><td colSpan="8" className="muted">No orders yet — run the customer journey.</td></tr>}</tbody>
          </table>
        )}
        {tab === 'handoffs' && (
          <table>
            <thead><tr><th>When</th><th>Stage</th><th>Reason</th><th>Business</th><th>Status</th><th /></tr></thead>
            <tbody>{d.handoffs.map((h) => (
              <tr key={h.id}>
                <td>{new Date(h.at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' })}</td><td>{h.stage}</td><td>{h.reason}</td>
                <td>{h.business || [h.profile?.businessType, h.profile?.city].filter(Boolean).join(', ') || '—'}</td>
                <td>{h.status}{h.assignee ? ` · ${h.assignee}` : ''}</td>
                <td>{h.status === 'open' && <><button className="ghost sm" onClick={() => api.assign(h.id, 'Field sales').then(refresh)}>Field</button> <button className="ghost sm" onClick={() => api.assign(h.id, 'Channel partner').then(refresh)}>Partner</button></>}</td>
              </tr>
            ))}{!d.handoffs.length && <tr><td colSpan="6" className="muted">No escalations. The advisor hands off when an owner asks for a person or KYC fails twice.</td></tr>}</tbody>
          </table>
        )}
        {tab === 'propensity' && p && (
          <>
            <p className="note">Logistic regression on {`5,000`} historical leads (GSTIN, Udyam, tier, size, spend, source, segment, current internet). Hold-out AUC <b>{p.model.testAuc}</b> vs base rate {Math.round(p.model.baseRate * 100)}%. Showing the top 30 of {p.total} stalled leads (dropped before needs assessment) for a field callback.</p>
            <table>
              <thead><tr><th>Score</th><th>Lead</th><th>Business</th><th>Segment</th><th>City</th><th>Source</th><th>GSTIN</th><th>Language</th><th>Dropped because</th></tr></thead>
              <tbody>{p.top.map((l) => (
                <tr key={l.leadId}><td><b>{Math.round(l.score * 100)}%</b></td><td>{l.leadId}</td><td>{l.business}</td><td>{l.segment}</td><td>{l.city}</td><td>{l.source}</td><td>{l.gstin || '—'}</td><td>{l.language}</td><td>{l.dropReason}</td></tr>
              ))}</tbody>
            </table>
          </>
        )}
        {tab === 'audit' && (
          <table>
            <thead><tr><th>When</th><th>Event</th><th>Detail (identifiers masked)</th></tr></thead>
            <tbody>{d.audit.map((a, i) => <tr key={i}><td>{new Date(a.at).toLocaleTimeString('en-IN')}</td><td>{a.event}</td><td className="mono">{JSON.stringify(Object.fromEntries(Object.entries(a).filter(([k]) => !['at', 'event'].includes(k))))}</td></tr>)}</tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function Kpi({ label, v, target }) {
  return <div className="kpi"><small>{label}</small><b>{v}</b><span>target {target}</span></div>;
}
