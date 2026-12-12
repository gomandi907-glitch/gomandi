// Admin -> push to every customer phone. Only the admin login can call this (Firebase ID token is checked).
const { accessToken, rtdb, cors, parse, sa } = require('./_fcm');
const API_KEY = process.env.FIREBASE_WEB_API_KEY || 'AIzaSyC6Lr5tFasxTiOKQCAg9k2aEyf9-oiIGnk';
const ADMINS = (process.env.ADMIN_EMAILS || 'admin.pin@gomandi.app').toLowerCase().split(',').map((x) => x.trim());
async function isAdmin(idToken) {
  if (!idToken) return false;
  const r = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + API_KEY, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }) });
  if (!r.ok) return false;
  const j = await r.json().catch(() => ({}));
  const u = j.users && j.users[0];
  return !!(u && u.email && ADMINS.indexOf(String(u.email).toLowerCase()) >= 0);
}
module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  try {
    const s = sa(); if (!s.private_key) return res.status(500).json({ ok: false, error: 'FIREBASE_SERVICE_ACCOUNT missing' });
    const b = parse(req);
    if (!(await isAdmin(b.idToken))) return res.status(403).json({ ok: false, error: 'Admin login chahiye (dobara login karo)' });
    const tok = await accessToken(s);
    const tokens = (await rtdb(tok, 'GET', 'user_ui/pushTokens')) || {};
    const keys = Object.keys(tokens);
    if (b.del || b.clearAll) {
      if (b.clearAll) { await rtdb(tok, 'DELETE', 'push_broadcasts'); await rtdb(tok, 'DELETE', 'push_opens'); return res.status(200).json({ ok: true }); }
      const did = String(b.del);
      if (!/^p\d{6,20}$/.test(did)) return res.status(400).json({ ok: false, error: 'bad id' });
      await rtdb(tok, 'DELETE', 'push_broadcasts/' + did); await rtdb(tok, 'DELETE', 'push_opens/' + did);
      return res.status(200).json({ ok: true });
    }
    if (b.history) {
      const h = (await rtdb(tok, 'GET', 'push_broadcasts')) || {};
      const arr = Object.keys(h).map((k) => Object.assign({ id: k }, h[k])).sort((x, y) => (y.ts || 0) - (x.ts || 0)).slice(0, 50);
      const opens = (await rtdb(tok, 'GET', 'push_opens')) || {};
      let users = null;
      for (const it of arr) {
        const o = opens[it.id] || {}; const ok = Object.keys(o);
        it.opens = ok.length;
        if (ok.length && users === null) users = (await rtdb(tok, 'GET', 'users')) || {};
        it.openers = ok.map((k) => ({ cid: o[k].cid || '', name: (users && users[o[k].cid] && users[o[k].cid].name) || '', ts: o[k].ts || 0 })).sort((x, y) => y.ts - x.ts).slice(0, 60);
      }
      return res.status(200).json({ ok: true, history: arr, devices: keys.length, native: keys.filter((k) => tokens[k] && tokens[k].native).length });
    }
    if (b.count) return res.status(200).json({ ok: true, devices: keys.length, native: keys.filter((k) => tokens[k] && tokens[k].native).length });
    const title = String(b.title || '').trim().slice(0, 80), body = String(b.body || '').trim().slice(0, 240);
    if (!title || !body) return res.status(400).json({ ok: false, error: 'Title aur message dono likho' });
    const image = /^https:\/\//.test(String(b.image || '')) ? String(b.image).slice(0, 500) : '';
    let url = String(b.url || '').trim().slice(0, 500);
    if (url && !/^https?:\/\//.test(url)) url = '';
    const id = 'p' + Date.now();
    // Every message opens the GoMandii site; "pb" lets us count who tapped it.
    if (!url) url = 'https://gomandi-pearl.vercel.app/';
    try { const u = new URL(url); u.searchParams.set('pb', id); url = u.toString(); } catch (e) {}
    const data = { type: 'promo', pid: id, title, body, image, url };
    const post = (t, native) => fetch('https://fcm.googleapis.com/v1/projects/' + s.project_id + '/messages:send', {
      method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: native
        ? { token: t, notification: { title, body, image: image || undefined }, data, android: { priority: 'HIGH', notification: { channel_id: 'gomandii_offers', sound: 'default' } } }
        : { token: t, data, android: { priority: 'HIGH' }, webpush: { headers: { Urgency: 'high', TTL: '86400' } } } })
    });
    const only = b.testOnly ? String(b.testOnly) : '';
    const list = only ? keys.filter((k) => tokens[k] && tokens[k].token === only) : keys;
    let sent = 0, dead = 0, fail = 0;
    for (let i = 0; i < list.length; i += 60) {
      await Promise.all(list.slice(i, i + 60).map(async (k) => {
        const t = tokens[k] || {}; if (!t.token) return;
        try {
          const r = await post(t.token, !!t.native);
          if (r.ok) sent++;
          else { const j = JSON.stringify(await r.json().catch(() => ({}))); if (/UNREGISTERED|NOT_FOUND|INVALID_ARGUMENT/.test(j)) { dead++; await rtdb(tok, 'DELETE', 'user_ui/pushTokens/' + k); } else fail++; }
        } catch (e) { fail++; }
      }));
    }
    if (!only) await rtdb(tok, 'PUT', 'push_broadcasts/' + id, { title, body, image, url, sent, dead, fail, devices: keys.length, ts: Date.now() });
    return res.status(200).json({ ok: true, sent, dead, fail, devices: keys.length });
  } catch (e) { return res.status(500).json({ ok: false, error: String(e && e.message || e).slice(0, 200) }); }
};
