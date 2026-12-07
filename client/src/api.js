const TOKEN_KEY = 'udyam_token';
export const auth = {
  token: () => { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } },
  set: (t) => { try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ } },
};

async function req(method, url, body, isForm) {
  const headers = {};
  if (!isForm && body) headers['content-type'] = 'application/json';
  const tok = auth.token();
  if (tok) headers.authorization = `Bearer ${tok}`;
  const res = await fetch(url, {
    method,
    headers,
    body: isForm ? body : body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && tok) { auth.set(null); window.dispatchEvent(new Event('udyam-logout')); }
  if (!res.ok) throw Object.assign(new Error(data.error || 'Request failed'), { data, status: res.status });
  return data;
}

export const api = {
  otpRequest: (phone) => req('POST', '/api/auth/otp/request', { phone }),
  otpVerify: (phone, otp, name) => req('POST', '/api/auth/otp/verify', { phone, otp, name }),
  login: (role, login, password) => req('POST', '/api/auth/login', { role, login, password }),
  logout: () => req('POST', '/api/auth/logout'),
  me: () => req('GET', '/api/auth/me'),
  myOrders: () => req('GET', '/api/my/orders'),
  advisorMode: () => req('GET', '/api/advisor/mode'),
  agentChat: (chatId, text, lang) => req('POST', '/api/agent/chat', { chatId, text, lang }),
  health: () => req('GET', '/api/health'),
  chat: (session, text) => req('POST', '/api/advisor/chat', { session, text }),
  quote: (profile, items) => req('POST', '/api/quote', { profile, items }),
  createOrder: (profile, items, contact, lang) => req('POST', '/api/orders', { profile, items, contact, lang }),
  order: (id) => req('GET', `/api/orders/${encodeURIComponent(id)}`),
  kycDemo: () => req('GET', '/api/kyc/demo'),
  kyc: (id, form) => req('POST', `/api/orders/${encodeURIComponent(id)}/kyc`, form, true),
  pay: (id, method) => req('POST', `/api/orders/${encodeURIComponent(id)}/pay`, { method }),
  advance: (id) => req('POST', `/api/admin/orders/${encodeURIComponent(id)}/advance`),
  overview: () => req('GET', '/api/admin/overview'),
  propensity: () => req('GET', '/api/admin/propensity'),
  assign: (id, assignee) => req('POST', `/api/admin/handoffs/${id}`, { assignee, status: 'assigned' }),
  reset: () => req('POST', '/api/admin/reset'),
};

export const inr = (n) => '₹' + Math.round(n || 0).toLocaleString('en-IN');
