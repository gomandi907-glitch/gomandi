// Online payment step 1 (server): checks the cart total, creates the Cashfree order, remembers the order safely on the server.
// POST { op:'config', phone }  -> { ok, enabled, mode }
// POST { op:'create', orderData } -> { ok, orderId, token, paymentSessionId, mode }
const crypto = require('crypto');
const { cors, parse } = require('./_fcm');
const { SITE, ENV, configured, last10, enabledFor, cf, db, ID_RE, near, accessToken, sa } = require('./_cf');

function checkOrder(od) {
  if (!od || typeof od !== 'object') return 'order missing';
  if (!ID_RE.test(String(od.orderId || ''))) return 'bad order id';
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
      return res.status(200).json({ ok: true, enabled: enabledFor(phone, b.email), mode: ENV() });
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

    const amount = Math.round(Number(od.billBreakdown.grandTotal) * 100) / 100;
    const phone = last10(od.receiverPhone) || last10(od.customerPhone) || '9999999999';
    const cust = 'c' + (String(b.cid || phone).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || phone);
    const expiry = new Date(Date.now() + 30 * 60 * 1000).toISOString();
    const body = {
      order_id: id,
      order_amount: amount,
      order_currency: 'INR',
      customer_details: { customer_id: cust, customer_phone: phone, customer_name: String(od.customerName || 'Customer').slice(0, 50) },
      order_meta: { return_url: SITE.replace(/\/?$/, '/') + '?cfo={order_id}', notify_url: SITE.replace(/\/?$/, '/') + 'api/cashfree-webhook' },
      order_expiry_time: expiry,
      order_note: 'GoMandii order ' + id
    };
    const r = await cf('/orders', 'POST', body);
    if (!r.ok || !r.data.payment_session_id) {
      return res.status(502).json({ ok: false, error: 'gateway_error', code: String(r.data.code || r.status), message: String(r.data.message || '').slice(0, 160) });
    }
    const token = crypto.randomBytes(12).toString('hex');
    const w = await db(tok, 'PUT', 'pay_pending/' + id, {
      status: 'CREATED', amount, cfOrderId: String(r.data.cf_order_id || ''), token, phone, cid: String(b.cid || ''), ts: Date.now(), env: ENV(), orderData: od
    });
    if (!w.ok) return res.status(500).json({ ok: false, error: 'save_failed' });
    return res.status(200).json({ ok: true, orderId: id, token, paymentSessionId: r.data.payment_session_id, mode: ENV() });
  } catch (e) {
    return res.status(500).json({ ok: false, error: 'server_error' });
  }
};
