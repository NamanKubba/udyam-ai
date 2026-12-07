import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

// Chat with the Claude-powered advisor agent. The conversation lives on the server; we keep only its id.
const KEY = 'agentchat';
const load = () => { try { return JSON.parse(sessionStorage.getItem(KEY)); } catch { return null; } };

const STARTERS = {
  en: ['Dental clinic in Pune, 8 staff, one location', 'Kirana store in Jaipur, need billing', 'Which cities do you serve?', 'What documents do I need?'],
  hi: ['पुणे में डेंटल क्लिनिक, 8 स्टाफ, एक जगह', 'जयपुर में किराना दुकान, बिलिंग चाहिए', 'आप किन शहरों में सेवा देते हैं?', 'कौन से दस्तावेज़ चाहिए?'],
};

export default function AgentAdvisor({ t, lang, onDone, onReset, onFallback }) {
  const saved = load();
  const [chatId, setChatId] = useState(saved?.chatId || null);
  const [msgs, setMsgs] = useState(saved?.msgs || []);
  const [rec, setRec] = useState(saved?.rec || null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [down, setDown] = useState(false);
  const end = useRef(null);

  useEffect(() => {
    try { sessionStorage.setItem(KEY, JSON.stringify({ chatId, msgs, rec })); } catch { /* ignore */ }
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [chatId, msgs, rec, busy]);

  const start = () => api.agentChat(null, '', lang)
    .then((r) => { setChatId(r.chatId); setMsgs([{ who: 'ai', text: r.reply }]); setDown(false); })
    .catch(() => setDown(true));

  // greet on first load; re-greet if the language changes before the owner has written anything
  useEffect(() => { if (msgs.length <= 1) start(); }, [lang]); // eslint-disable-line react-hooks/exhaustive-deps

  async function send(value) {
    const v = (value ?? text).trim();
    if (!v || busy) return;
    setText('');
    setMsgs((m) => [...m, { who: 'me', text: v }]);
    setBusy(true);
    try {
      const r = await api.agentChat(chatId, v, lang);
      if (r.chatId !== chatId) setChatId(r.chatId);
      setMsgs((m) => [...m, { who: 'ai', text: r.reply, handoff: r.handoff }]);
      if (r.recommendation) setRec(r.recommendation);
      setDown(false);
    } catch (e) {
      setMsgs((m) => [...m, { who: 'ai', text: e.message || 'Network problem — please try again.', error: true }]);
      if (e.data?.fallback) setDown(true);
    } finally { setBusy(false); }
  }

  const restart = () => { sessionStorage.removeItem(KEY); setMsgs([]); setRec(null); setChatId(null); onReset(); start(); };

  return (
    <section className="card chat">
      <div className="chat-head">
        <div className="ava">AI</div>
        <div><b>Udyam AI Advisor</b><small>{t.tagline}</small></div>
        <button className="ghost sm" onClick={restart}>{t.restart}</button>
      </div>
      <div className="msgs">
        {msgs.map((m, i) => <div key={i} className={`bubble ${m.who}${m.error ? ' err' : ''}`}>{m.text}</div>)}
        {busy && <div className="bubble ai typing"><i /><i /><i /></div>}
        {down && (
          <div className="bubble ai">
            {lang === 'hi' ? 'AI सलाहकार अभी उपलब्ध नहीं है। आप दोबारा कोशिश कर सकते हैं या क्विक सलाहकार इस्तेमाल करें।' : 'The AI advisor is unavailable. You can try again, or use the quick advisor.'}
            <div className="row" style={{ marginTop: '.5rem' }}>
              <button className="ghost sm" onClick={() => (msgs.length ? setDown(false) : start())}>{lang === 'hi' ? 'फिर कोशिश करें' : 'Try again'}</button>
              <button className="primary sm" onClick={onFallback}>{lang === 'hi' ? 'क्विक सलाहकार' : 'Quick advisor'}</button>
            </div>
          </div>
        )}
        {rec && (
          <div className="rec">
            <div className="rec-top">
              <span className="pill">{rec.segmentName}</span>
              <h3>{lang === 'hi' ? rec.bundleNameHi : rec.bundleName}</h3>
              <div className="price">₹{rec.quote.monthly.toLocaleString('en-IN')}<small>{t.perMonth} + GST</small></div>
            </div>
            <ul className="mini">
              {rec.quote.lines.map((l) => <li key={l.productId}><span>{l.name}{l.qty > 1 ? ` × ${l.qty}` : ''}</span><span>₹{l.monthly.toLocaleString('en-IN')}</span></li>)}
            </ul>
            <button className="primary block" onClick={() => onDone(rec)}>{t.seeQuote} →</button>
          </div>
        )}
        <div ref={end} />
      </div>
      {msgs.length <= 1 && !down && (
        <div className="chips">{STARTERS[lang].map((c) => <button key={c} onClick={() => send(c)}>{c}</button>)}</div>
      )}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <input value={text} maxLength={800} onChange={(e) => setText(e.target.value)} placeholder={t.typeHere} aria-label={t.typeHere} />
        <button className="primary" disabled={busy || !text.trim() || !chatId}>{t.send}</button>
      </form>
      <button className="link" disabled={!chatId || busy} onClick={() => send(lang === 'hi' ? 'मुझे किसी व्यक्ति से बात करनी है' : 'I want to talk to a person')}>{t.talkHuman}</button>
    </section>
  );
}
