import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

const load = () => { try { return JSON.parse(sessionStorage.getItem('chat')); } catch { return null; } };

export default function Advisor({ t, lang, onDone, onReset }) {
  const saved = load();
  const [msgs, setMsgs] = useState(saved?.msgs || []);
  const [session, setSession] = useState(saved?.session || { lang });
  const [chips, setChips] = useState(saved?.chips || []);
  const [needChips, setNeedChips] = useState(saved?.needChips || []);
  const [picked, setPicked] = useState([]);
  const [rec, setRec] = useState(saved?.rec || null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef(null);

  useEffect(() => {
    sessionStorage.setItem('chat', JSON.stringify({ msgs, session, chips, needChips, rec }));
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [msgs, session, chips, needChips, rec]);

  // greet on first load; re-greet if the language changes before the owner has answered
  useEffect(() => {
    if (msgs.length > 1) { setSession((x) => ({ ...x, lang })); return; }
    api.chat({ lang }, '').then((r) => { setMsgs([{ who: 'ai', text: r.reply }]); setSession(r.session); setChips([]); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  async function send(value) {
    const v = (value ?? text).trim();
    if (!v || busy) return;
    setText(''); setChips([]); setNeedChips([]); setPicked([]);
    setMsgs((m) => [...m, { who: 'me', text: v }]);
    setBusy(true);
    try {
      const r = await api.chat({ ...session, lang }, v);
      setSession(r.session);
      setMsgs((m) => [...m, { who: 'ai', text: r.reply, handoff: r.handoff }]);
      setChips(r.chips || []);
      setNeedChips(r.needChips || []);
      if (r.recommendation) setRec(r.recommendation);
    } catch {
      setMsgs((m) => [...m, { who: 'ai', text: 'Network problem — please try again.' }]);
    } finally { setBusy(false); }
  }

  const restart = () => { sessionStorage.removeItem('chat'); setMsgs([]); setRec(null); onReset(); setSession({ lang }); api.chat({ lang }, '').then((r) => { setMsgs([{ who: 'ai', text: r.reply }]); setSession(r.session); }); };

  return (
    <section className="card chat">
      <div className="chat-head">
        <div className="ava">AI</div>
        <div><b>Udyam AI Advisor</b><small>{t.tagline}</small></div>
        <button className="ghost sm" onClick={restart}>{t.restart}</button>
      </div>
      <div className="msgs">
        {msgs.map((m, i) => (
          <div key={i} className={`bubble ${m.who}`}>{m.text}</div>
        ))}
        {busy && <div className="bubble ai typing"><i /><i /><i /></div>}
        {rec && (
          <div className="rec">
            <div className="rec-top">
              <span className="pill">{rec.segmentName}</span>
              <h3>{lang === 'hi' ? rec.bundleNameHi : rec.bundleName}</h3>
              <div className="price">₹{rec.quote.monthly.toLocaleString('en-IN')}<small>{t.perMonth} + GST</small></div>
            </div>
            <p className="why"><b>{t.why}: </b>{rec.why}</p>
            <ul className="mini">
              {rec.items.filter((i) => i.selected).map((i) => {
                const l = rec.quote.lines.find((x) => x.productId === i.productId);
                return <li key={i.productId}><span>{l.name}{l.qty > 1 ? ` × ${l.qty}` : ''}</span><span>₹{l.monthly.toLocaleString('en-IN')}</span></li>;
              })}
            </ul>
            <button className="primary block" onClick={() => onDone(rec)}>{t.seeQuote} →</button>
          </div>
        )}
        <div ref={end} />
      </div>
      {needChips.length > 0 && (
        <div className="chips multi">
          {needChips.map((c) => (
            <button key={c.key} className={picked.includes(c.key) ? 'on' : ''} onClick={() => setPicked((p) => (p.includes(c.key) ? p.filter((x) => x !== c.key) : [...p, c.key]))}>{c.label}</button>
          ))}
          <button className="primary sm" disabled={!picked.length} onClick={() => send(needChips.filter((c) => picked.includes(c.key)).map((c) => c.label).join(', '))}>OK ✓</button>
        </div>
      )}
      {chips.length > 0 && (
        <div className="chips">{chips.map((c) => <button key={c} onClick={() => send(c)}>{c}</button>)}</div>
      )}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={t.typeHere} aria-label={t.typeHere} />
        <button className="primary" disabled={busy || !text.trim()}>{t.send}</button>
      </form>
      <button className="link" onClick={() => send(lang === 'hi' ? 'किसी व्यक्ति से बात करनी है' : 'I want to talk to a person')}>{t.talkHuman}</button>
    </section>
  );
}
