// Online payment step 1 (server, Razorpay): checks the cart total, creates the Razorpay order, remembers the order safely on the server.
// POST { op:'config', phone, email }  -> { ok, enabled, mode }
// POST { op:'create', orderData, cid, email } -> { ok, orderId, token, rzpOrderId, keyId, amount, callbackUrl, mode }
const crypto = require('crypto');
const { cors, parse } = require('./_fcm');
const { siteBase, KEY_ID, configured, MODE, enabledFor, rzp, last10, db, ID_RE, UID_RE, near, accessToken, sa } = require('./_rzp');

function checkOrder(od) {
  if (!od || typeof od !== 'object') return 'order missing';
  if (!ID_RE.test(String(od.orderId || ''))) return 'bad order id';
  if (od.purpose === 'wallet') { // wallet top-up: no items, only an amount and whose wallet
    if (!/^MW\d{6}$/.test(String(od.orderId))) return 'bad order id';
    const a = Number(od.walletAmount);
    if (!isFinite(a) || Math.floor(a) !== a || a < 10 || a > 10000) return 'amount out of range';
    if (!UID_RE.test(String(od.uid || ''))) return 'bad user';
    return '';
  }
  if (!/^MF\d{6}$/.test(String(od.orderId))) return 'bad order id';
  if (JSON.stringify(od).length > 60000) return 'order too large';
  const items = Array.isArray(od.items) ? od.items : [];
  if (!items.length || items.length > 80) return 'bad items';
  let sub = 0;
  for (const it of items) {
    const p = Number(it && it.price), q = Number(it && it.qty);
    if (!isFinite(p) || p < 0 || p > 100000) return 'bad price';
    if (!isFinite(q) || q < 1 || q > 200 || Math.floor(q) !== q) return 'bad qty';
    sub += p * q;
  }
  const b = od.billBreakdown || {};
  const h = Number(b.handlingCharge) || 0, d = Number(b.deliveryCharge) || 0, t = Number(b.deliveryTip) || 0, c = Number(b.couponDiscount) || 0;
  if (!near(sub, b.itemsTotal)) return 'items total mismatch';
  let exp = sub + h + d + t - c; if (exp < 0) exp = 0;
  const g = Number(b.grandTotal);
  if (!isFinite(g) || !near(exp, g)) return 'grand total mismatch';
  if (g < 1 || g > 50000) return 'amount out of range';
  return '';
}

module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'POST only' });
  try {
    const b = parse(req);
    const op = String(b.op || 'create');
    if (op === 'config') {
      const phone = b.phone || last10(((b.orderData || {}).customerPhone));
      return res.status(200).json({ ok: true, enabled: enabledFor(phone, b.email), mode: MODE() });
    }
    if (op !== 'create') return res.status(400).json({ ok: false, error: 'bad op' });
    if (!configured()) return res.status(503).json({ ok: false, error: 'not_configured' });
    const od = b.orderData;
    const bad = checkOrder(od);
    if (bad) return res.status(400).json({ ok: false, error: bad });
    if (!enabledFor(od.customerPhone, b.email)) return res.status(403).json({ ok: false, error: 'online_off' });

    const tok = await accessToken(sa());
    const id = String(od.orderId);
    const used = await db(tok, 'GET', 'pay_pending/' + id + '/status');
    const used2 = await db(tok, 'GET', 'orders/' + id + '/orderId');
    if ((used.ok && used.json) || (used2.ok && used2.json)) return res.status(409).json({ ok: false, error: 'order_id_used' });

    const isW = od.purpose === 'wallet';
    const amount = isW ? Number(od.walletAmount) : Math.round(Number(od.billBreakdown.grandTotal) * 100) / 100;
    const paise = Math.round(amount * 100);
    const phone = last10(od.receiverPhone) || last10(od.customerPhone) || '';
    const r = await rzp('/orders', 'POST', {
      amount: paise,
      currency: 'INR',
      receipt: id,
      notes: isW ? { app: 'GoMandii', orderId: id, purpose: 'wallet_topup' } : { app: 'GoMandii', orderId: id }
    });
    if (!r.ok || !r.data.id) {
      const e = (r.data && r.data.error) || {};
      return res.status(502).json({ ok: false, error: 'gateway_error', code: String(e.code || r.status), message: String(e.description || '').slice(0, 160) });
    }
    const token = crypto.randomBytes(12).toString('hex');
    const w = await db(tok, 'PUT', 'pay_pending/' + id, {
      gateway: 'razorpay', status: 'CREATED', amount, amountPaise: paise, rzpOrderId: String(r.data.id), token, phone,
      cid: String(b.cid || ''), ts: Date.now(), env: MODE(), orderData: od
    });
    if (!w.ok) return res.status(500).json({ ok: false, error: 'save_failed' });
    return res.status(200).json({
      ok: true, orderId: id, token, rzpOrderId: String(r.data.id), keyId: KEY_ID(), amount: paise,
      callbackUrl: siteBase() + 'api/rzp-callback?oid=' + encodeURIComponent(id), mode: MODE()
    });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'server_error' });
  }
};
