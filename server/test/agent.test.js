// AI advisor agent: tools, guardrails and the tool-use loop, driven by a scripted fake Claude client (no API key needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCity, matchBusinessType, HANDLERS, checkReply, allowedAmounts, runAgentTurn, setAgentClient, agentChat, agentStats, getTools } from '../src/agent.js';
import { getAgentChat } from '../src/store.js';

const newChat = () => ({ id: 't', userId: 'u', lang: 'en', messages: [], verified: {}, turns: 0 });
const resp = (content, stop_reason = 'end_turn') => ({ content, stop_reason, usage: { input_tokens: 10, output_tokens: 5 } });
const toolUse = (id, name, input) => ({ type: 'tool_use', id, name, input });
const txt = (t) => ({ type: 'text', text: t });
const lastToolResults = (params) => params.messages.at(-1).content.map((b) => ({ ...b, data: JSON.parse(b.content) }));
function fakeClient(script) {
  const calls = [];
  return { calls, beta: { messages: { create: async (p) => { calls.push(structuredClone(p)); const f = script.shift(); if (!f) throw new Error('script exhausted'); return typeof f === 'function' ? f(p) : f; } } } };
}

// ---------------- data checks ----------------
test('cities: only our dataset is serviced; aliases, Hindi names and typos handled', () => {
  assert.equal(findCity('Pune').serviced, true);
  assert.equal(findCity('Bangalore').city, 'Bengaluru');
  assert.equal(findCity('पुणे').city, 'Pune');
  const k = findCity('Kanpur');
  assert.equal(k.serviced, false);
  assert.deepEqual(findCity('Puen').did_you_mean, ['Pune']);
});

test('business types: matched against our dataset', () => {
  assert.equal(matchBusinessType('kirana').type, 'kirana store');
  assert.equal(matchBusinessType('Dental Clinics').segmentName, 'Professional offices');
  assert.equal(matchBusinessType('pharmacy chain').type, 'pharmacy chain');
  assert.equal(matchBusinessType('clinic'), null); // ambiguous -> the agent must judge
  assert.equal(matchBusinessType('quota'), null);
});

test('verify_business: rejects non-businesses, accepts real unlisted ones on the agent\'s assessment', () => {
  const chat = newChat();
  assert.equal(HANDLERS.verify_business({ business: 'quota', assessment: 'not_a_business', proposed_segment: 'micro' }, chat).verified, false);
  assert.equal(chat.verified.business, undefined);
  assert.equal(HANDLERS.verify_business({ business: '!!!', assessment: 'real_business', proposed_segment: 'micro' }, chat).verified, false);
  const t = HANDLERS.verify_business({ business: 'tattoo studio', assessment: 'real_business', proposed_segment: 'micro' }, chat);
  assert.deepEqual([t.verified, t.in_our_dataset], [true, false]);
  // dataset wins over the model's segment guess
  HANDLERS.verify_business({ business: 'dental clinic', assessment: 'real_business', proposed_segment: 'micro' }, chat);
  assert.equal(chat.verified.business.segment, 'prof');
});

test('recommend_plan refuses until city and business are verified', () => {
  const chat = newChat();
  const args = { employees: 8, sites: 1, has_gstin: true, needs: ['internet'], mobile_lines: null, cameras: null, machines: null, vehicles: null, wants_wireless: false };
  assert.match(HANDLERS.recommend_plan(args, chat).error, /City not verified/);
  HANDLERS.check_city({ city: 'Kanpur' }, chat);
  assert.match(HANDLERS.recommend_plan(args, chat).error, /City not verified/); // unserviced city doesn't count
  HANDLERS.check_city({ city: 'Pune' }, chat);
  assert.match(HANDLERS.recommend_plan(args, chat).error, /Business not verified/);
  HANDLERS.verify_business({ business: 'dental clinic', assessment: 'real_business', proposed_segment: 'prof' }, chat);
  const r = HANDLERS.recommend_plan(args, chat);
  assert.equal(r.bundle, 'Professional Plus');
  assert.equal(r.monthly_total_inr, r.included.reduce((s, l) => s + l.monthly_inr, 0));
  assert.equal(chat.lastRecommendation.profile.city, 'Pune');
  assert.match(HANDLERS.recommend_plan({ ...args, employees: 0 }, chat).error, /employees/);
});

// ---------------- reply checks ----------------
test('reply check: prices must come from tool results', () => {
  const msgs = [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: JSON.stringify({ monthly_total_inr: 4146, setup: 0 }) }] }];
  const allowed = allowedAmounts(msgs);
  assert.equal(checkReply('Your total is ₹4,146 per month.', allowed), null);
  assert.match(checkReply('Your total is ₹3,999 per month.', allowed), /₹3,999/);
  assert.match(checkReply('Only 999 rupees!', allowed), /999/);
  assert.match(checkReply('Total ₹४,१४७', allowed), /4,147/); // Hindi digits are checked too
  assert.match(checkReply('You get 20% off this month', allowed), /discount/);
  assert.match(checkReply('I called recommend_plan for you', allowed), /internal/);
  assert.equal(checkReply('We offer a Toll-free Number too.', allowed), null);
});

// ---------------- the loop ----------------
test('request uses Opus 5.5, refusal fallbacks, effort, caching and strict tools', async () => {
  const c = fakeClient([resp([txt('Hello! Tell me about your business.')])]);
  setAgentClient(c);
  await runAgentTurn(newChat(), 'hi');
  const p = c.calls[0];
  assert.equal(p.model, 'claude-opus-5-5');
  assert.deepEqual(p.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(p.fallbacks, 'default');
  assert.equal(p.output_config.effort, 'medium');
  assert.deepEqual(p.cache_control, { type: 'ephemeral' });
  assert.equal(p.tools.length, 7);
  assert.ok(p.tools.every((t) => t.strict));
  assert.equal(p.temperature, undefined); assert.equal(p.thinking, undefined);
});

test('unserviced city: tool says no, agent tells the customer', async () => {
  const chat = newChat();
  setAgentClient(fakeClient([
    resp([toolUse('a', 'check_city', { city: 'Kanpur' })], 'tool_use'),
    (p) => { const r = lastToolResults(p)[0]; assert.equal(r.data.serviced, false); return resp([txt("Sorry, we don't service Kanpur yet.")]); },
  ]));
  assert.equal(await runAgentTurn(chat, 'I have a shop in Kanpur'), "Sorry, we don't service Kanpur yet.");
  assert.equal(chat.verified.city, undefined);
  assert.deepEqual(chat.messages.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
});

test('full flow: verify city + business, recommend, quote the tool\'s exact total', async () => {
  const chat = newChat();
  const thinking = { type: 'thinking', thinking: '', signature: 'sig123' };
  setAgentClient(fakeClient([
    resp([thinking, toolUse('a', 'check_city', { city: 'Pune' }), toolUse('b', 'verify_business', { business: 'dental clinic', assessment: 'real_business', proposed_segment: 'prof' })], 'tool_use'),
    resp([toolUse('c', 'recommend_plan', { employees: 8, sites: 1, has_gstin: true, needs: ['internet'], mobile_lines: null, cameras: null, machines: null, vehicles: null, wants_wireless: false })], 'tool_use'),
    (p) => { const r = lastToolResults(p)[0].data; return resp([txt(`${r.bundle}: ₹${r.monthly_total_inr.toLocaleString('en-IN')}/month + GST ₹${r.gst_18pct_inr.toLocaleString('en-IN')}.`)]); },
  ]));
  const reply = await runAgentTurn(chat, 'Dental clinic in Pune, 8 staff, 1 location, GST yes, need internet');
  assert.match(reply, /^Professional Plus: ₹[\d,]+\/month/);
  assert.equal(chat.recommendationUpdated, true);
  // both parallel tool results come back in ONE user message, and thinking blocks are kept unchanged
  assert.equal(chat.messages[2].content.length, 2);
  assert.deepEqual(chat.messages[1].content[0], thinking);
});

test('invented price: draft is discarded, model is asked to rewrite, rewrite is shown', async () => {
  const chat = newChat();
  const before = agentStats.corrections;
  const c = fakeClient([
    resp([txt('Our fibre costs only ₹499 a month!')]),
    resp([txt('Happy to help — which city is your business in?')]),
  ]);
  setAgentClient(c);
  assert.equal(await runAgentTurn(chat, 'how much is internet?'), 'Happy to help — which city is your business in?');
  assert.equal(agentStats.corrections, before + 1);
  const second = c.calls[1].messages;
  assert.equal(second.at(-1).role, 'system');
  assert.match(second.at(-1).content, /₹499/);
  // the bad draft never enters the history as something the assistant said
  assert.ok(!JSON.stringify(chat.messages.filter((m) => m.role === 'assistant')).includes('₹499'));
});

test('invented price twice: a safe answer built from our data is sent instead', async () => {
  const chat = newChat();
  setAgentClient(fakeClient([resp([txt('Only ₹499!')]), resp([txt('Ok, ₹450 then.')])]));
  const reply = await runAgentTurn(chat, 'price?');
  assert.match(reply, /^Sorry, I could not confirm that just now/);
  assert.ok(!reply.includes('450'));
});

test('refusal: scope message, nothing else', async () => {
  setAgentClient(fakeClient([resp([], 'refusal')]));
  assert.match(await runAgentTurn(newChat(), 'something unsafe'), /only help with Udyam AI/);
});

test('API failure: the turn is rolled back so the saved history stays valid', async () => {
  const { chatId } = await agentChat({ text: '', lang: 'en', userId: 'u1' });
  setAgentClient(fakeClient([() => { throw new Error('529 overloaded'); }]));
  await assert.rejects(agentChat({ chatId, text: 'hello', lang: 'en', userId: 'u1' }));
  assert.equal((await getAgentChat(chatId)).messages.length, 0);
  // another user can't continue this chat: they get a fresh one
  const other = await agentChat({ chatId, text: 'hi', lang: 'en', userId: 'u2' });
  assert.notEqual(other.chatId, chatId);
});

test('tool definitions list every product and need from our data', () => {
  const t = getTools();
  assert.equal(t.find((x) => x.name === 'price_custom_plan').input_schema.properties.items.items.properties.product_id.enum.length, 25);
});

// ---------------- Groq provider ----------------
const gResp = (message, finish_reason = 'stop') => ({ choices: [{ message, finish_reason }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
const gCall = (id, name, args) => ({ id, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });
function fakeGroq(script) {
  const calls = [];
  return { calls, chat: { completions: { create: async (p) => { calls.push(structuredClone(p)); const f = script.shift(); if (!f) throw new Error('script exhausted'); return typeof f === 'function' ? f(p) : f; } } } };
}

test('groq: request uses gpt-oss-120b with tools and no visible reasoning', async () => {
  const g = fakeGroq([gResp({ role: 'assistant', content: 'Hello! Tell me about your business.' })]);
  setAgentClient(g, 'groq');
  await runAgentTurn(newChat(), 'hi');
  const p = g.calls[0];
  assert.equal(p.model, 'openai/gpt-oss-120b');
  assert.equal(p.messages[0].role, 'system');
  assert.equal(p.tools.length, 7);
  assert.equal(p.tools[0].type, 'function');
  assert.equal(p.include_reasoning, false);
});

test('groq: unserviced city flow, tool results in OpenAI format', async () => {
  const chat = newChat();
  setAgentClient(fakeGroq([
    gResp({ role: 'assistant', content: null, tool_calls: [gCall('c1', 'check_city', { city: 'Kanpur' }), gCall('c2', 'verify_business', { business: 'quota', assessment: 'not_a_business', proposed_segment: 'micro' })] }, 'tool_calls'),
    (p) => { const tools = p.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content)); assert.equal(tools[0].serviced, false); assert.equal(tools[1].verified, false); return gResp({ role: 'assistant', content: "Sorry, we don't service Kanpur yet." }); },
  ]), 'groq');
  assert.equal(await runAgentTurn(chat, 'quota in Kanpur'), "Sorry, we don't service Kanpur yet.");
  assert.deepEqual(chat.messages.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'assistant']);
});

test('groq: invented price is corrected; tool prices are allowed', async () => {
  const chat = newChat();
  setAgentClient(fakeGroq([
    gResp({ role: 'assistant', content: 'Internet is just ₹299!' }),
    gResp({ role: 'assistant', content: 'Which city is your business in?' }),
  ]), 'groq');
  assert.equal(await runAgentTurn(chat, 'price?'), 'Which city is your business in?');
  assert.equal(chat.messages.at(-2).role, 'system');
});

test('groq: rate limit on the main model switches to the backup model', async () => {
  const g = fakeGroq([
    () => { throw Object.assign(new Error('Rate limit reached'), { status: 429 }); },
    gResp({ role: 'assistant', content: 'Hi! What does your business do?' }),
  ]);
  setAgentClient(g, 'groq');
  assert.equal(await runAgentTurn(newChat(), 'hello'), 'Hi! What does your business do?');
  assert.deepEqual(g.calls.map((c) => c.model), ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
});

test('groq: a malformed tool call is retried; bad JSON arguments get an error result', async () => {
  const chat = newChat();
  const g = fakeGroq([
    () => { throw Object.assign(new Error('400 tool_use_failed'), { status: 400, error: { error: { code: 'tool_use_failed' } } }); },
    gResp({ role: 'assistant', content: null, tool_calls: [gCall('c1', 'check_city', '{city: Pune')] }, 'tool_calls'),
    (p) => { assert.match(p.messages.at(-1).content, /not valid JSON/); return gResp({ role: 'assistant', content: 'Which city again?' }); },
  ]);
  setAgentClient(g, 'groq');
  assert.equal(await runAgentTurn(chat, 'Pune'), 'Which city again?');
  assert.equal(g.calls.length, 3);
});

test('groq: an unknown segment from the model falls back to the rules engine', () => {
  const chat = newChat();
  const r = HANDLERS.verify_business({ business: 'tattoo studio', assessment: 'real_business', proposed_segment: 'retail' }, chat);
  assert.equal(r.verified, true);
  assert.equal(chat.verified.business.segment, 'micro');
  setAgentClient(null, 'anthropic'); // leave other tests on the default provider
});
