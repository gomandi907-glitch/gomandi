// Cashfree calls this by itself when a payment finishes (backup in case the customer's phone never came back).
// We do NOT trust the message. We only take the order id from it and ask Cashfree directly (same check as verify).
const { cors, parse } = require('./_fcm');
const { configured, db, lookup, markPaid, ID_RE, accessToken, sa } = require('./_cf');

module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    if (req.method !== 'POST') return res.status(200).json({ ok: true });
    const b = parse(req);
    const o = (b && b.data && b.data.order) || {};
    const id = String(o.order_id || '');
    if (!ID_RE.test(id) || !configured()) return res.status(200).json({ ok: true });
    const tok = await accessToken(sa());
    const g = await db(tok, 'GET', 'pay_pending/' + id);
    const rec = g.ok ? g.json : null;
    if (!rec || rec.status === 'PAID') return res.status(200).json({ ok: true });
    const info = await lookup(id, rec.amount);
    if (info.status === 'PAID') await markPaid(tok, id, rec, info);
    else if (info.status === 'MISMATCH') await db(tok, 'PATCH', 'pay_pending/' + id, { status: 'MISMATCH', paidSeen: info.paid });
    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(200).json({ ok: true });
  }
};
