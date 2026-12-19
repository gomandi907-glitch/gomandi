// Razorpay calls this by itself when a payment finishes (backup in case the customer's phone never came back).
// We do NOT trust the message. We only take the order id from it and ask Razorpay directly (same check as verify).
// Optional: add this URL in Razorpay Dashboard > Webhooks, event "order.paid".
const { cors, parse } = require('./_fcm');
const { configured, lookup, markPaid, db, ID_RE, accessToken, sa } = require('./_rzp');

module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    if (req.method !== 'POST' || !configured()) return res.status(200).json({ ok: true });
    const b = parse(req);
    const o = (b && b.payload && b.payload.order && b.payload.order.entity) || {};
    const id = String(o.receipt || '');
    if (!ID_RE.test(id)) return res.status(200).json({ ok: true });
    const tok = await accessToken(sa());
    const g = await db(tok, 'GET', 'pay_pending/' + id);
    const rec = g.ok ? g.json : null;
    if (!rec || rec.gateway !== 'razorpay' || rec.status === 'PAID') return res.status(200).json({ ok: true });
    if (String(o.id || '') !== String(rec.rzpOrderId || '')) return res.status(200).json({ ok: true });
    const info = await lookup(rec);
    if (info.status === 'PAID') await markPaid(tok, id, rec, info);
    else if (info.status === 'MISMATCH') await db(tok, 'PATCH', 'pay_pending/' + id, { status: 'MISMATCH', paidSeen: info.paid });
    return res.status(200).json({ ok: true });
  } catch (e) {
    return res.status(200).json({ ok: true });
  }
};
