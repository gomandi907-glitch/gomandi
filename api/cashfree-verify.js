// Online payment step 3 (server): asks Cashfree directly whether the money really arrived.
// POST { orderId, token, op:'check'|'abandon'|'placed' }
// -> { ok, status: PAID | PENDING | FAILED | UNPAID | CANCELLED | ERROR, orderData? (only when PAID) }
const { cors, parse } = require('./_fcm');
const { configured, cf, db, lookup, markPaid, ID_RE, accessToken, sa } = require('./_cf');

module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });
  try {
    const b = parse(req);
    const id = String(b.orderId || '');
    const op = String(b.op || 'check');
    if (!ID_RE.test(id) || !b.token) return res.status(400).json({ ok: false, error: 'bad request' });
    if (!configured()) return res.status(503).json({ ok: false, error: 'not_configured' });
    const tok = await accessToken(sa());
    const g = await db(tok, 'GET', 'pay_pending/' + id);
    const rec = g.ok ? g.json : null;
    if (!rec) return res.status(404).json({ ok: false, error: 'not_found' });
    if (String(rec.token) !== String(b.token)) return res.status(403).json({ ok: false, error: 'forbidden' });

    if (op === 'placed') {
      if (rec.status === 'PAID') await db(tok, 'PATCH', 'pay_pending/' + id, { placed: true, placedAt: Date.now() });
      return res.status(200).json({ ok: true, status: rec.status });
    }

    if (rec.status === 'PAID') return res.status(200).json({ ok: true, status: 'PAID', placed: !!rec.placed, orderData: rec.orderData });

    const info = await lookup(id, rec.amount);
    if (info.status === 'PAID') {
      const od = await markPaid(tok, id, rec, info);
      return res.status(200).json({ ok: true, status: 'PAID', placed: false, orderData: od });
    }
    if (info.status === 'MISMATCH') {
      await db(tok, 'PATCH', 'pay_pending/' + id, { status: 'MISMATCH', paidSeen: info.paid });
      return res.status(200).json({ ok: true, status: 'ERROR' });
    }
    if (info.status === 'ERROR') return res.status(200).json({ ok: true, status: 'ERROR' });

    if (op === 'abandon' && (info.status === 'UNPAID' || info.status === 'FAILED')) {
      // close the Cashfree order so it can never be paid later by mistake
      const t = await cf('/orders/' + encodeURIComponent(id), 'PATCH', { order_status: 'TERMINATED' });
      await db(tok, 'PATCH', 'pay_pending/' + id, { status: 'CANCELLED', cancelledAt: Date.now(), terminated: !!t.ok });
      return res.status(200).json({ ok: true, status: 'CANCELLED' });
    }
    return res.status(200).json({ ok: true, status: info.status });
  } catch (e) {
    return res.status(200).json({ ok: true, status: 'ERROR' });
  }
};
