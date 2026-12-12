// Auto (personal) push notifications for customers. Free: rules, no paid AI.
// Called once a day by a GitHub Actions schedule ({cron:true}) and by the admin page (idToken).
const { accessToken, rtdb, cors, parse, sa } = require('./_fcm');
const API_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyC6Lr5tFasxTiOKQCAg9k2aEyf9-oiIGnk';
const ADMINS = (process.env.ADMIN_EMAILS || 'admin.pin@gomandi.app').toLowerCase().split(',').map((x) => x.trim());
const DAY = 86400000;
const SITE = process.env.SITE_URL || 'https://gomandi-pearl.vercel.app/';

const DEFAULT_CFG = {
  enabled: false,
  newUserDays: 1,      // installed but never ordered, after this many days
  lapsedDays: 4,       // ordered before, silent this many days (or their usual gap)
  winbackDays: 14,     // long gone
  monthlyDays: 27,     // monthly ration pattern due
  minGapDays: 2,       // at most one auto message per customer in this many days
  ruleCooldownDays: 7, // same rule again only after this many days
  sched: [
    { id: 's1', on: true, time: '06:00', kind: 'all', title: 'Good morning {name} ☀️', body: 'Subah ki taaza sabziyan, doodh aur rashan abhi order kijiye, ghar tak delivery.' },
    { id: 's2', on: true, time: '10:00', kind: 'personal', title: '', body: '' },
    { id: 's3', on: true, time: '17:30', kind: 'all', title: 'Sham ka saman 🌆 {name}', body: 'Raat ke khane ke liye taaza sabzi aur rashan mangwa lijiye. Aaj ke offers dekhiye!' }
  ],
  rules: {
    new_user: { on: true, title: 'Namaste {name}! 👋', body: 'GoMandii par aaj taaza saman aaya hai. Pehla order karke dekhiye 🥬' },
    lapsed: { on: true, title: '{name}, aaj aapke liye saman hai 🛒', body: 'Aapka pasandida {item} aur taaza sabziyan taiyaar hain. Abhi order kijiye!' },
    weekly: { on: true, title: 'Is hafte ka saman 🥦', body: 'Roz ka rashan khatam hone se pehle mangwa lijiye, ghar tak delivery.' },
    monthly: { on: true, title: 'Mahine ka rashan 🛍️', body: 'Atta, dal, chawal ek saath mangwaiye. Pichhli baar ki tarah ghar tak delivery.' },
    winback: { on: true, title: 'Aapki yaad aa rahi hai 💚', body: 'Wapas aaiye, aaj ke offers aur taaza saman dekhiye.' }
  }
};
function mergeCfg(c) {
  const o = JSON.parse(JSON.stringify(DEFAULT_CFG)); c = c || {};
  for (const k of ['newUserDays', 'lapsedDays', 'winbackDays', 'monthlyDays', 'minGapDays', 'ruleCooldownDays']) { const v = Number(c[k]); if (v > 0 && v < 400) o[k] = v; }
  o.enabled = !!c.enabled;
  for (const r of Object.keys(o.rules)) { const x = (c.rules || {})[r]; if (x) { o.rules[r].on = x.on !== false; if (x.title) o.rules[r].title = String(x.title).slice(0, 80); if (x.body) o.rules[r].body = String(x.body).slice(0, 240); } }
  let src = Array.isArray(c.sched) ? c.sched : null;
  if (!src) { // old format (morning/evening) -> keep the texts
    src = o.sched.map((x) => { const old = x.id === 's1' ? (c.slots || {}).morning : x.id === 's3' ? (c.slots || {}).evening : null; return old ? Object.assign({}, x, { on: old.on !== false, title: old.title || x.title, body: old.body || x.body }) : x; });
  }
  const seen = {}; o.sched = [];
  for (const x of src.slice(0, 12)) {
    if (!x || typeof x !== 'object') continue;
    let id = String(x.id || '').replace(/[^a-z0-9]/gi, '').slice(0, 12).toLowerCase(); if (!id || seen[id]) id = 's' + Math.random().toString(36).slice(2, 8); seen[id] = 1;
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(x.time || '')); if (!m || +m[1] > 23 || +m[2] > 59) continue;
    const kind = x.kind === 'personal' ? 'personal' : 'all';
    o.sched.push({ id, on: x.on !== false, time: ('0' + m[1]).slice(-2) + ':' + m[2], kind, title: String(x.title || '').slice(0, 80), body: String(x.body || '').slice(0, 240) });
  }
  return o;
}
async function isAdmin(idToken) {
  if (!idToken) return false;
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + API_KEY, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }) });
  if (!r.ok) return false;
  const j = await r.json().catch(() => ({}));
  const u = j.users && j.users[0];
  return !!(u && u.email && ADMINS.indexOf(String(u.email).toLowerCase()) >= 0);
}
const sk = (v) => String(v == null ? '' : v).replace(/[.#$\[\]\/]/g, '_');
const dg = (v) => String(v == null ? '' : v).replace(/\D/g, '');
function fill(t, v) { return String(t || '').replace(/\{name\}/g, v.name || '').replace(/\{item\}/g, v.item || 'saman').replace(/\s+/g, ' ').replace(/^[,\s]+/, '').replace(/\s+([,!?.])/g, '$1').trim(); }

// Build per-customer order facts from all orders.
function orderFacts(orders) {
  const by = {};
  for (const id of Object.keys(orders || {})) {
    const o = orders[id]; if (!o || typeof o !== 'object') continue;
    const st = String(o.orderStatus || o.status || '');
    if (/cancel|reject|fail/i.test(st)) continue;
    const ph = String(o.customerPhone || ''); if (!ph) continue;
    const at = Number(o.createdAt || o.timestamp || 0); if (!at) continue;
    const k = sk(ph);
    const f = by[k] || (by[k] = { times: [], items: {}, big: [] });
    f.times.push(at);
    const items = Array.isArray(o.items) ? o.items : [];
    for (const it of items) { const n = String((it && (it.title || it.name)) || '').trim(); if (n) f.items[n] = (f.items[n] || 0) + (Number(it.qty) || 1); }
    const tot = Number(o.billBreakdown && o.billBreakdown.itemsTotal || o.total || 0);
    if (tot >= 1000 || items.length >= 8) f.big.push(at);
  }
  for (const k of Object.keys(by)) by[k].times.sort((a, b) => a - b), by[k].big.sort((a, b) => a - b);
  return by;
}
function topItem(f) { let b = '', n = 0; for (const k of Object.keys(f.items || {})) if (f.items[k] > n) { n = f.items[k]; b = k; } return b.length > 40 ? b.slice(0, 40) : b; }
function avgGap(t) { if (t.length < 2) return 0; let s = 0; for (let i = 1; i < t.length; i++) s += t[i] - t[i - 1]; return s / (t.length - 1) / DAY; }

// Decide which rule (if any) fits this customer today.
function pick(cfg, now, c) {
  const days = (a) => (now - a) / DAY;
  const R = cfg.rules;
  if (!c.f || !c.f.times.length) {
    if (R.new_user.on && days(c.installAt || now) >= cfg.newUserDays) return 'new_user';
    return null;
  }
  const last = c.f.times[c.f.times.length - 1], since = days(last), gap = avgGap(c.f.times);
  if (R.monthly.on && c.f.big.length >= 2 && days(c.f.big[c.f.big.length - 1]) >= cfg.monthlyDays && days(c.f.big[c.f.big.length - 1]) < 60) return 'monthly';
  if (since >= cfg.winbackDays && R.winback.on) return 'winback';
  if (R.weekly.on && gap >= 4 && gap <= 10 && since >= gap) return 'weekly';
  if (R.lapsed.on && since >= Math.max(cfg.lapsedDays, gap ? Math.min(gap, 10) : 0)) return 'lapsed';
  return null;
}

async function plan(tok, cfg, now) {
  const tokens = (await rtdb(tok, 'GET', 'user_ui/pushTokens')) || {};
  const users = (await rtdb(tok, 'GET', 'users')) || {};
  const orders = (await rtdb(tok, 'GET', 'orders')) || {};
  const state = (await rtdb(tok, 'GET', 'push_auto/state')) || {};
  const facts = orderFacts(orders);
  const groups = {}; // customer key -> {tokens:[], ...}
  for (const h of Object.keys(tokens)) {
    const t = tokens[h]; if (!t || !t.token) continue;
    const cid = t.cid ? sk(t.cid) : '';
    const key = cid ? 'c_' + cid : 't_' + h;
    const g = groups[key] || (groups[key] = { key, cid, list: [], installAt: now });
    g.list.push({ h, token: t.token, native: !!t.native });
    g.installAt = Math.min(g.installAt, Number(t.ts) || now);
  }
  const out = [];
  for (const key of Object.keys(groups)) {
    const g = groups[key];
    g.f = g.cid ? (facts[g.cid] || (dg(g.cid) && facts[sk(dg(g.cid))]) || null) : null;
    const u = g.cid ? (users[g.cid] || {}) : {};
    const name = String(u.name || u.fullName || '').trim().split(/\s+/)[0] || '';
    const rule = pick(cfg, now, g);
    if (!rule) continue;
    const st = state[key] || {};
    if (st.last && now - st.last < cfg.minGapDays * DAY) continue;
    if (st.rules && st.rules[rule] && now - st.rules[rule] < cfg.ruleCooldownDays * DAY) continue;
    if (rule === 'new_user' && (st.n || 0) >= 3) continue;
    const vars = { name, item: g.f ? topItem(g.f) : '' };
    const tpl = cfg.rules[rule];
    out.push({ key, rule, tokens: g.list, title: fill(tpl.title, vars), body: fill(tpl.body, vars) });
  }
  return { out, total: Object.keys(groups).length, state };
}

// Morning / evening: one general message to every registered phone (personal rules run in the 10:00 "noon" slot).
async function planSlot(tok, cfg, item) {
  const tokens = (await rtdb(tok, 'GET', 'user_ui/pushTokens')) || {};
  const users = (await rtdb(tok, 'GET', 'users')) || {};
  const groups = {};
  for (const h of Object.keys(tokens)) {
    const t = tokens[h]; if (!t || !t.token) continue;
    const cid = t.cid ? sk(t.cid) : '';
    const key = cid ? 'c_' + cid : 't_' + h;
    (groups[key] || (groups[key] = { key, cid, list: [] })).list.push({ h, token: t.token, native: !!t.native });
  }
  const tpl = item;
  const out = Object.keys(groups).map((key) => {
    const g = groups[key]; const u = g.cid ? (users[g.cid] || {}) : {};
    const name = String(u.name || u.fullName || '').trim().split(/\s+/)[0] || '';
    return { key, rule: 'all', tokens: g.list, title: fill(tpl.title, { name }), body: fill(tpl.body, { name }) };
  });
  return { out, total: out.length, state: {} };
}

const tmin = (t) => { const m = /^(\d+):(\d+)$/.exec(t); return m ? (+m[1]) * 60 + (+m[2]) : 0; };
const istNow = (now) => { const d = new Date(now + 19800000); return { day: d.toISOString().slice(0, 10), mins: d.getUTCHours() * 60 + d.getUTCMinutes() }; };

// Send one scheduled item ("personal" = rule based, "all" = same text to every phone).
async function execute(tok, s, cfg, item, by) {
  const now = Date.now();
  const personal = item.kind === 'personal';
  const p = personal ? await plan(tok, cfg, now) : await planSlot(tok, cfg, item);
  const bid = 'p' + now;
  const surl = personal ? SITE : SITE + (SITE.indexOf('?') < 0 ? '?' : '&') + 'pb=' + bid;
  // Phones get a data-only message: the app itself builds the notification (GoMandii logo, tap opens app).
  const post = (t, native, m) => fetch('https://fcm.googleapis.com/v1/projects/' + s.project_id + '/messages:send', {
    method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: native
      ? { token: t, data: m.data, android: { priority: 'HIGH', ttl: '86400s' } }
      : { token: t, data: m.data, android: { priority: 'HIGH' }, webpush: { headers: { Urgency: 'high', TTL: '86400' } } } })
  });
  let sent = 0, dead = 0, fail = 0; const byRule = {};
  const jobs = p.out;
  for (let i = 0; i < jobs.length; i += 40) {
    await Promise.all(jobs.slice(i, i + 40).map(async (j) => {
      const m = { data: { type: 'promo', pid: 'a' + now, title: j.title, body: j.body, image: '', url: surl } };
      let ok = false;
      for (const t of j.tokens) {
        try {
          const r = await post(t.token, t.native, m);
          if (r.ok) ok = true;
          else { const x = JSON.stringify(await r.json().catch(() => ({}))); if (/UNREGISTERED|NOT_FOUND|INVALID_ARGUMENT/.test(x)) { dead++; await rtdb(tok, 'DELETE', 'user_ui/pushTokens/' + t.h); } else fail++; }
        } catch (e) { fail++; }
      }
      if (ok) {
        sent++; byRule[j.rule] = (byRule[j.rule] || 0) + 1;
        if (!personal) return;
        const st = p.state[j.key] || {}; const rules = st.rules || {}; rules[j.rule] = now;
        await rtdb(tok, 'PUT', 'push_auto/state/' + j.key, { last: now, rules, n: (st.n || 0) + 1 });
      }
    }));
  }
  if (!personal && sent) await rtdb(tok, 'PUT', 'push_broadcasts/' + bid, { title: item.title, body: item.body, image: '', url: surl, sent, dead, fail, devices: p.total, ts: now, auto: item.time });
  await rtdb(tok, 'PUT', 'push_auto/log/a' + now, { ts: now, slot: item.time, kind: item.kind, customers: p.total, sent, dead, fail, byRule, by });
  return { time: item.time, kind: item.kind, customers: p.total, sent, dead, fail };
}

module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST' && !(req.method === 'GET' && req.query && req.query.cron)) return res.status(405).json({ ok: false });
  try {
    const s = sa(); if (!s.private_key) return res.status(500).json({ ok: false, error: 'FIREBASE_SERVICE_ACCOUNT missing' });
    const b = req.method === 'GET' ? { cron: true } : parse(req);
    const admin = !b.cron && await isAdmin(b.idToken);
    if (!b.cron && !admin) return res.status(403).json({ ok: false, error: 'Admin login chahiye (dobara login karo)' });
    const tok = await accessToken(s);
    const cfg = mergeCfg(await rtdb(tok, 'GET', 'push_auto/cfg'));
    const now = Date.now();
    if (admin && b.op === 'get') {
      const log = (await rtdb(tok, 'GET', 'push_auto/log')) || {};
      const last = Object.keys(log).map((k) => Object.assign({ id: k }, log[k])).sort((x, y) => y.ts - x.ts).slice(0, 10);
      const tk = (await rtdb(tok, 'GET', 'user_ui/pushTokens')) || {};
      const ids = Object.keys(tk);
      return res.status(200).json({ ok: true, cfg, devices: ids.length, linked: ids.filter((k) => tk[k] && tk[k].cid).length, log: last, lastCheck: (await rtdb(tok, 'GET', 'push_auto/lastCheck')) || 0 });
    }
    if (admin && b.op === 'set') {
      const nc = mergeCfg(b.cfg);
      // A time added/changed after it already passed today must not fire at once; it starts tomorrow.
      const old = mergeCfg(await rtdb(tok, 'GET', 'push_auto/cfg')); const t = istNow(now);
      const ran = (await rtdb(tok, 'GET', 'push_auto/ran')) || {}; const keep = {};
      nc.sched.forEach((it) => { const o = old.sched.find((x) => x.id === it.id); keep[it.id] = ran[it.id] || ''; if ((!o || o.time !== it.time) && t.mins >= tmin(it.time)) keep[it.id] = t.day; });
      await rtdb(tok, 'PUT', 'push_auto/cfg', nc); await rtdb(tok, 'PUT', 'push_auto/ran', keep);
      return res.status(200).json({ ok: true });
    }
    if (admin && b.op === 'preview') {
      const p = await plan(tok, Object.assign({}, cfg), now);
      const by = {}; p.out.forEach((x) => (by[x.rule] = (by[x.rule] || 0) + 1));
      return res.status(200).json({ ok: true, customers: p.total, willSend: p.out.length, byRule: by, samples: p.out.slice(0, 6).map((x) => ({ rule: x.rule, title: x.title, body: x.body })) });
    }
    if (admin && (b.op === 'run' || b.op === 'runitem')) {
      let item = { id: 'manual', time: 'abhi', kind: 'personal', title: '', body: '' };
      if (b.op === 'runitem') { item = cfg.sched.find((x) => x.id === String(b.id)); if (!item) return res.status(400).json({ ok: false, error: 'Ye time nahi mila, page refresh karo' }); }
      const r = await execute(tok, s, cfg, item, 'admin');
      return res.status(200).json({ ok: true, customers: r.customers, sent: r.sent, dead: r.dead, fail: r.fail });
    }
    if (!b.cron) return res.status(400).json({ ok: false, error: 'op galat hai' });
    // cron: called often (every 30 min). Sends every time that is due today and not sent yet. A late timer only delays it.
    await rtdb(tok, 'PUT', 'push_auto/lastCheck', now);
    if (!cfg.enabled) return res.status(200).json({ ok: true, skipped: 'off' });
    const t = istNow(now); const ran = (await rtdb(tok, 'GET', 'push_auto/ran')) || {};
    const due = cfg.sched.filter((it) => it.on && ran[it.id] !== t.day && t.mins >= tmin(it.time) && t.mins < tmin(it.time) + 240);
    const done = [];
    for (const it of due) {
      await rtdb(tok, 'PUT', 'push_auto/ran/' + it.id, t.day);
      done.push(await execute(tok, s, cfg, it, 'auto'));
    }
    return res.status(200).json({ ok: true, ran: done, due: due.length });
  } catch (e) { return res.status(500).json({ ok: false, error: String(e && e.message || e).slice(0, 200) }); }
};
