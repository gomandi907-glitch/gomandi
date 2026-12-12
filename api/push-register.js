// Customer app saves its phone's push token here (server writes with the service account, so no DB rules needed).
const { accessToken, rtdb, cors, parse, sa, hashTok } = require('./_fcm');
module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  try {
    const s = sa(); if (!s.private_key) return res.status(500).json({ ok: false, error: 'FIREBASE_SERVICE_ACCOUNT missing' });
    const b = parse(req);
    const token = String(b.token || '');
    if (token.length < 50 || token.length > 400 || /[^A-Za-z0-9:_\-]/.test(token)) return res.status(400).json({ ok: false, error: 'bad token' });
    const tok = await accessToken(s);
    const h = hashTok(token);
    await rtdb(tok, 'PUT', 'user_ui/pushTokens/' + h, {
      token, native: b.native ? 1 : 0, uid: String(b.uid || '').slice(0, 60), cid: String(b.cid || '').slice(0, 80), ts: Date.now(),
      ua: String(b.ua || '').slice(0, 90)
    });
    return res.status(200).json({ ok: true, id: h });
  } catch (e) { return res.status(500).json({ ok: false, error: String(e && e.message || e).slice(0, 200) }); }
};
