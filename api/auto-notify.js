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
  slots: {
    morning: { on: true, title: 'Good morning {name} ☀️', body: 'Subah ki taaza sabziyan, doodh aur rashan abhi order kijiye, ghar tak delivery.' },
    evening: { on: true, title: 'Sham ka saman 🌆 {name}', body: 'Raat ke khane ke liye taaza sabzi aur rashan mangwa lijiye. Aaj ke offers dekhiye!' }
  },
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
  for (const k of Object.keys(o.slots)) { const x = (c.slots || {})[k]; if (x) { o.slots[k].on = x.on !== false; if (x.title) o.slots[k].title = String(x.title).slice(0, 80); if (x.body) o.slots[k].body = String(x.body).slice(0, 240); } }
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
async function planSlot(tok, cfg, slot) {
  const tokens = (await rtdb(tok, 'GET', 'user_ui/pushTokens')) || {};
  const users = (await rtdb(tok, 'GET', 'users')) || {};
  const groups = {};
  for (const h of Object.keys(tokens)) {
    const t = tokens[h]; if (!t || !t.token) continue;
    const cid = t.cid ? sk(t.cid) : '';
    const key = cid ? 'c_' + cid : 't_' + h;
    (groups[key] || (groups[key] = { key, cid, list: [] })).list.push({ h, token: t.token, native: !!t.native });
  }
  const tpl = cfg.slots[slot];
  const out = Object.keys(groups).map((key) => {
    const g = groups[key]; const u = g.cid ? (users[g.cid] || {}) : {};
    const name = String(u.name || u.fullName || '').trim().split(/\s+/)[0] || '';
    return { key, rule: slot, tokens: g.list, title: fill(tpl.title, { name }), body: fill(tpl.body, { name }) };
  });
  return { out, total: out.length, state: {} };
}

module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  try {
    const s = sa(); if (!s.private_key) return res.status(500).json({ ok: false, error: 'FIREBASE_SERVICE_ACCOUNT missing' });
    const b = parse(req);
    const admin = !b.cron && await isAdmin(b.idToken);
    if (!b.cron && !admin) return res.status(403).json({ ok: false, error: 'Admin login chahiye (dobara login karo)' });
    const tok = await accessToken(s);
    const cfg = mergeCfg(await rtdb(tok, 'GET', 'push_auto/cfg'));
    const now = Date.now();
    const slot = ['morning', 'evening'].indexOf(b.slot) >= 0 ? b.slot : 'noon';
    if (admin && b.op === 'get') {
      const log = (await rtdb(tok, 'GET', 'push_auto/log')) || {};
      const last = Object.keys(log).map((k) => Object.assign({ id: k }, log[k])).sort((x, y) => y.ts - x.ts).slice(0, 8);
      const tk = (await rtdb(tok, 'GET', 'user_ui/pushTokens')) || {};
      const ids = Object.keys(tk);
      return res.status(200).json({ ok: true, cfg, devices: ids.length, linked: ids.filter((k) => tk[k] && tk[k].cid).length, log: last });
    }
    if (admin && b.op === 'set') {
      await rtdb(tok, 'PUT', 'push_auto/cfg', mergeCfg(b.cfg));
      return res.status(200).json({ ok: true });
    }
    if (admin && b.op === 'preview' && slot !== 'noon') {
      const p = await planSlot(tok, cfg, slot);
      return res.status(200).json({ ok: true, customers: p.total, willSend: cfg.slots[slot].on ? p.out.length : 0, byRule: {}, samples: p.out.slice(0, 3).map((x) => ({ rule: slot, title: x.title, body: x.body })) });
    }
    if (admin && b.op === 'preview') {
      const p = await plan(tok, Object.assign({}, cfg), now);
      const by = {}; p.out.forEach((x) => (by[x.rule] = (by[x.rule] || 0) + 1));
      return res.status(200).json({ ok: true, customers: p.total, willSend: p.out.length, byRule: by, samples: p.out.slice(0, 6).map((x) => ({ rule: x.rule, title: x.title, body: x.body })) });
    }
    // run (cron or admin "abhi chalao")
    if (b.cron) {
      if (!cfg.enabled) return res.status(200).json({ ok: true, skipped: 'off' });
      if (slot !== 'noon' && !cfg.slots[slot].on) return res.status(200).json({ ok: true, skipped: 'slot off' });
      const lrKey = slot === 'noon' ? 'push_auto/lastRun' : 'push_auto/lastRun_' + slot;
      const lr = await rtdb(tok, 'GET', lrKey);
      if (lr && now - Number(lr) < 20 * 3600000) return res.status(200).json({ ok: true, skipped: 'recent' });
    } else if (!(admin && b.op === 'run')) {
      return res.status(400).json({ ok: false, error: 'op galat hai' });
    }
    await rtdb(tok, 'PUT', slot === 'noon' ? 'push_auto/lastRun' : 'push_auto/lastRun_' + slot, now);
    const p = slot === 'noon' ? await plan(tok, cfg, now) : await planSlot(tok, cfg, slot);
    const bid = 'p' + now; // generic slot messages are listed in Push Notification history with "kisne khola"
    const surl = slot === 'noon' ? SITE : SITE + (SITE.indexOf('?') < 0 ? '?' : '&') + 'pb=' + bid;
    const post = (t, native, m) => fetch('https://fcm.googleapis.com/v1/projects/' + s.project_id + '/messages:send', {
      method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: native
        ? { token: t, notification: { title: m.title, body: m.body }, data: m.data, android: { priority: 'HIGH', notification: { channel_id: 'gomandii_offers', sound: 'default' } } }
        : { token: t, data: m.data, android: { priority: 'HIGH' }, webpush: { headers: { Urgency: 'high', TTL: '86400' } } } })
    });
    let sent = 0, dead = 0, fail = 0; const by = {};
    const jobs = p.out;
    for (let i = 0; i < jobs.length; i += 40) {
      await Promise.all(jobs.slice(i, i + 40).map(async (j) => {
        const m = { title: j.title, body: j.body, data: { type: 'promo', pid: 'a' + now, title: j.title, body: j.body, image: '', url: surl } };
        let ok = false;
        for (const t of j.tokens) {
          try {
            const r = await post(t.token, t.native, m);
            if (r.ok) ok = true;
            else { const x = JSON.stringify(await r.json().catch(() => ({}))); if (/UNREGISTERED|NOT_FOUND|INVALID_ARGUMENT/.test(x)) { dead++; await rtdb(tok, 'DELETE', 'user_ui/pushTokens/' + t.h); } else fail++; }
          } catch (e) { fail++; }
        }
        if (ok) {
          sent++; by[j.rule] = (by[j.rule] || 0) + 1;
          if (slot !== 'noon') return;
          const st = p.state[j.key] || {}; const rules = st.rules || {}; rules[j.rule] = now;
          await rtdb(tok, 'PUT', 'push_auto/state/' + j.key, { last: now, rules, n: (st.n || 0) + 1 });
        }
      }));
    }
    if (slot !== 'noon' && sent) await rtdb(tok, 'PUT', 'push_broadcasts/' + bid, { title: cfg.slots[slot].title, body: cfg.slots[slot].body, image: '', url: surl, sent, dead, fail, devices: p.total, ts: now, auto: slot });
    await rtdb(tok, 'PUT', 'push_auto/log/a' + now, { ts: now, slot, customers: p.total, sent, dead, fail, byRule: by, by: b.cron ? 'auto' : 'admin' });
    return res.status(200).json({ ok: true, customers: p.total, sent, dead, fail, byRule: by });
  } catch (e) { return res.status(500).json({ ok: false, error: String(e && e.message || e).slice(0, 200) }); }
};
