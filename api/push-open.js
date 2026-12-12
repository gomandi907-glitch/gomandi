// Customer app tells us "this phone opened broadcast pb". Counts each customer once.
const { accessToken, rtdb, cors, parse, sa } = require('./_fcm');
module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  try {
    const s = sa(); if (!s.private_key) return res.status(500).json({ ok: false });
    const b = parse(req);
    const pb = String(b.pb || '');
    if (!/^p\d{6,20}$/.test(pb)) return res.status(400).json({ ok: false });
    const cid = String(b.cid || '').slice(0, 80);
    const dev = String(b.dev || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 30);
    const id = (cid || (dev ? 'd_' + dev : '')).replace(/[.$#\[\]\/]/g, '_');
    if (!id) return res.status(400).json({ ok: false });
    const tok = await accessToken(s);
    const exists = await rtdb(tok, 'GET', 'push_broadcasts/' + pb + '/ts');
    if (!exists) return res.status(200).json({ ok: true, skipped: 1 });
    const had = await rtdb(tok, 'GET', 'push_opens/' + pb + '/' + id);
    if (!had) await rtdb(tok, 'PUT', 'push_opens/' + pb + '/' + id, { cid, ts: Date.now() });
    return res.status(200).json({ ok: true });
  } catch (e) { return res.status(500).json({ ok: false }); }
};
