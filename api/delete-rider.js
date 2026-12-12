// Admin -> permanently delete one delivery rider (all of his data). Only the admin login can call this.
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
    const uid = String(b.uid || '');
    if (!uid || /[.#$\[\]\/]/.test(uid) || uid.length > 128) return res.status(400).json({ ok: false, error: 'Rider id galat hai' });
    const tok = await accessToken(s);
    const gone = [];
    const del = async (path) => { await rtdb(tok, 'DELETE', path); gone.push(path); };
    // direct nodes
    for (const p of ['delivery_partners/' + uid, 'delivery_partner_docs/' + uid, 'delivery_help/' + uid, 'delivery_app_feedback/' + uid]) await del(p);
    // duplicate-check index (aadhar / pan / phone hashes that point to this rider)
    const idx = (await rtdb(tok, 'GET', 'delivery_idx')) || {};
    for (const kind of Object.keys(idx)) {
      const m = idx[kind] || {};
      for (const h of Object.keys(m)) if (m[h] === uid) await del('delivery_idx/' + kind + '/' + h);
    }
    // push tokens + SOS records of this rider
    const pt = (await rtdb(tok, 'GET', 'delivery_ui/pushTokens')) || {};
    for (const k of Object.keys(pt)) { const t = pt[k] || {}; if (t.partnerId === uid || t.uid === uid) await del('delivery_ui/pushTokens/' + k); }
    const sos = (await rtdb(tok, 'GET', 'delivery_sos')) || {};
    for (const k of Object.keys(sos)) { const t = sos[k] || {}; if (t.partnerId === uid) await del('delivery_sos/' + k); }
    // Firebase login account of the rider (best effort)
    let authDeleted = false;
    try {
      const r = await fetch('https://identitytoolkit.googleapis.com/v1/projects/' + s.project_id + '/accounts:delete', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify({ localId: uid }) });
      authDeleted = r.ok;
    } catch (e) { /* ignore */ }
    return res.status(200).json({ ok: true, removed: gone.length, authDeleted });
  } catch (e) { return res.status(500).json({ ok: false, error: String(e && e.message || e).slice(0, 200) }); }
};
