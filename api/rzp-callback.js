// Razorpay sends the customer's browser here (POST) right after a successful payment.
// We check the signature, ask Razorpay directly (same as verify), then send the customer back to the app with ?rzo=<order id>.
// The message is never trusted on its own: only the order id is used, and the money is confirmed with Razorpay's server.
const { configured, sigOk, lookup, markPaid, siteBase, db, ID_RE, accessToken, sa } = require('./_rzp');

function form(req) {
  let b = req.body;
  if (typeof b === 'string') {
    try { b = Object.fromEntries(new URLSearchParams(b)); } catch (e) { b = {}; }
  }
  return b && typeof b === 'object' ? b : {};
}

module.exports = async (req, res) => {
  const q = (req.query && req.query.oid) || '';
  const oid = String(Array.isArray(q) ? q[0] : q);
  const back = siteBase() + (ID_RE.test(oid) ? (oid.indexOf('MW') === 0 ? '?wto=' : '?rzo=') + encodeURIComponent(oid) : '');
  try {
    if (req.method === 'POST' && ID_RE.test(oid) && configured()) {
      const b = form(req);
      const rid = String(b.razorpay_order_id || ''), pid = String(b.razorpay_payment_id || ''), sig = String(b.razorpay_signature || '');
      const tok = await accessToken(sa());
      const g = await db(tok, 'GET', 'pay_pending/' + oid);
      const rec = g.ok ? g.json : null;
      if (rec && rec.gateway === 'razorpay' && rec.status !== 'PAID' && rec.rzpOrderId === rid && sigOk(rid, pid, sig)) {
        const info = await lookup(rec);
        if (info.status === 'PAID') await markPaid(tok, oid, rec, info);
      }
    }
  } catch (e) { /* the app will verify again anyway */ }
  res.statusCode = 303;
  res.setHeader('Location', back);
  res.setHeader('Cache-Control', 'no-store');
  res.end();
};
