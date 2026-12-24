// Shared helpers for Razorpay (Vercel serverless). Env (set in Vercel, never in code):
//   RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET
//   RAZORPAY_TEST_USERS = optional. Comma list of emails / 10-digit phones. If set, ONLY those customers can pay online
//                         (use this for your first real test, then delete the variable to open it to everyone).
// Underscore file = helper only (Vercel does not expose it as an endpoint).
// Uses only _fcm.js (the Firebase login helper that push notifications already use). Nothing else is needed.
const crypto = require('crypto');
const { accessToken, sa, DB } = require('./_fcm');

const SITE = process.env.SITE_URL || 'https://gomandi-pearl.vercel.app/';
const last10 = (v) => { const d = String(v == null ? '' : v).replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
const ID_RE = /^M[FW]\d{6}$/; // MF = shop order, MW = wallet top-up
const UID_RE = /^[A-Za-z0-9_.:-]{3,128}$/;
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.011;

// Firebase Realtime Database REST with the service account (bypasses rules, server only).
async function db(tok, method, path, body) {
  const r = await fetch(DB + '/' + path + '.json', {
    method,
    headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let json = null;
  try { json = await r.json(); } catch (e) { json = null; }
  return { ok: r.ok, status: r.status, json };
}

const KEY_ID = () => String(process.env.RAZORPAY_KEY_ID || '').trim();
const KEY_SECRET = () => String(process.env.RAZORPAY_KEY_SECRET || '').trim();
const configured = () => !!(KEY_ID() && KEY_SECRET());
const MODE = () => (KEY_ID().indexOf('rzp_live_') === 0 ? 'live' : 'test');
const siteBase = () => SITE.replace(/\/?$/, '/');

const onlyList = () => String(process.env.RAZORPAY_TEST_USERS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
function enabledFor(phone, email) {
  if (!configured()) return false;
  const list = onlyList();
  if (!list.length) return true;
  const e = String(email || '').trim().toLowerCase();
  if (e && list.indexOf(e) >= 0) return true;
  const p = last10(phone);
  return !!p && list.map(last10).indexOf(p) >= 0;
}

async function rzp(path, method, body) {
  const r = await fetch('https://api.razorpay.com/v1' + path, {
    method: method || 'GET',
    headers: {
      Authorization: 'Basic ' + Buffer.from(KEY_ID() + ':' + KEY_SECRET()).toString('base64'),
      'Content-Type': 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = {};
  try { data = await r.json(); } catch (e) { data = {}; }
  return { ok: r.ok, status: r.status, data };
}

// Razorpay signs "order_id|payment_id" with the key secret. Constant-time compare.
function sigOk(orderId, paymentId, signature) {
  try {
    const exp = crypto.createHmac('sha256', KEY_SECRET()).update(String(orderId) + '|' + String(paymentId)).digest('hex');
    const a = Buffer.from(exp), b = Buffer.from(String(signature || ''));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch (e) { return false; }
}

// Ask Razorpay directly what happened to this order.
// Returns one of: PAID | PENDING | FAILED | UNPAID | MISMATCH | ERROR
// rec = the saved pay_pending record (rec.rzpOrderId, rec.amountPaise)
async function lookup(rec) {
  const oid = rec && rec.rzpOrderId;
  const paise = Number(rec && rec.amountPaise);
  if (!oid || !paise) return { status: 'ERROR' };
  const p = await rzp('/orders/' + encodeURIComponent(oid) + '/payments', 'GET');
  if (!p.ok) return { status: 'ERROR', http: p.status };
  const items = Array.isArray(p.data.items) ? p.data.items : [];
  if (!items.length) return { status: 'UNPAID' };
  const cur = (x) => String(x.currency || 'INR').toUpperCase();
  // 1) already captured with the right amount
  const cap = items.filter((x) => String(x.status) === 'captured')[0];
  if (cap) {
    if (Number(cap.amount) !== paise || cur(cap) !== 'INR') return { status: 'MISMATCH', paid: Number(cap.amount) / 100 };
    return { status: 'PAID', rzpPaymentId: String(cap.id), method: String(cap.method || '') };
  }
  // 2) authorised (money held, not yet captured): capture it now, then confirm
  const auth = items.filter((x) => String(x.status) === 'authorized')[0];
  if (auth) {
    if (Number(auth.amount) !== paise || cur(auth) !== 'INR') return { status: 'MISMATCH', paid: Number(auth.amount) / 100 };
    const c = await rzp('/payments/' + encodeURIComponent(auth.id) + '/capture', 'POST', { amount: paise, currency: 'INR' });
    let ok = c.ok && String((c.data || {}).status) === 'captured';
    if (!ok) { // maybe it was captured a moment ago by Razorpay's own auto-capture: look again
      const g = await rzp('/payments/' + encodeURIComponent(auth.id), 'GET');
      ok = g.ok && String((g.data || {}).status) === 'captured';
    }
    return ok ? { status: 'PAID', rzpPaymentId: String(auth.id), method: String(auth.method || '') } : { status: 'PENDING' };
  }
  // 3) a payment is still in progress (UPI approval pending etc.)
  const now = Date.now() / 1000;
  const live = items.some((x) => String(x.status) === 'created' && now - Number(x.created_at || 0) < 20 * 60);
  if (live) return { status: 'PENDING' };
  return { status: 'FAILED' };
}

// ---- Wallet top-up: credit the customer's GoMandii wallet, exactly once, only from server code after Razorpay confirmed the money ----
async function fb(tok, method, path, body, extra) {
  const r = await fetch(DB + '/' + path + '.json', {
    method,
    headers: Object.assign({ Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, extra || {}),
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let json = null;
  try { json = await r.json(); } catch (e) { json = null; }
  return { ok: r.ok, status: r.status, json, etag: r.headers.get('etag') };
}
async function creditWallet(tok, id, rec) {
  const od = rec.orderData || {};
  const uid = String(od.uid || '');
  const amt = Math.round(Number(rec.amount) * 100) / 100;
  if (od.purpose !== 'wallet' || !/^MW\d{6}$/.test(id) || !UID_RE.test(uid) || !(amt >= 1) || amt > 100000) return { ok: false, why: 'bad_record' };
  // 1) claim this payment id once (create-only write using Firebase ETag)
  const g = await fb(tok, 'GET', 'wallet_topups/' + id, undefined, { 'X-Firebase-ETag': 'true' });
  if (!g.ok) return { ok: false, why: 'claim_read' };
  if (g.json) return { ok: true, already: true, status: g.json.status };
  const c = await fb(tok, 'PUT', 'wallet_topups/' + id, { uid, amount: amt, ts: Date.now(), status: 'CLAIMED', rzpPaymentId: String(rec.rzpPaymentId || '') }, { 'if-match': g.etag || 'null_etag' });
  if (c.status === 412) return { ok: true, already: true };
  if (!c.ok) return { ok: false, why: 'claim_write' };
  // 2) add the money (compare-and-set loop, safe even if the customer pays two top-ups at the same moment)
  for (let i = 0; i < 10; i++) {
    const b = await fb(tok, 'GET', 'wallets/' + uid + '/balance', undefined, { 'X-Firebase-ETag': 'true' });
    if (!b.ok) continue;
    const next = Math.round(((Number(b.json) || 0) + amt) * 100) / 100;
    const w = await fb(tok, 'PUT', 'wallets/' + uid + '/balance', next, { 'if-match': b.etag || 'null_etag' });
    if (w.status === 412) continue;
    if (!w.ok) break;
    const at = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });
    await fb(tok, 'POST', 'wallet_txn/' + uid, { type: 'credit', amount: amt, note: 'Money added (Razorpay)', at, ts: Date.now(), balanceAfter: next, by: 'topup', ref: id });
    await fb(tok, 'PATCH', 'wallet_topups/' + id, { status: 'CREDITED', balanceAfter: next, creditedAt: Date.now() });
    return { ok: true, credited: amt, balanceAfter: next };
  }
  await fb(tok, 'PATCH', 'wallet_topups/' + id, { status: 'NEEDS_MANUAL_CHECK' });
  return { ok: false, why: 'balance_write' };
}

// Mark a pending record PAID and return the final order data (payment fields filled by the server).
async function markPaid(tok, orderId, rec, info) {
  const now = Date.now();
  const od = Object.assign({}, rec.orderData || {}, {
    paymentMethod: 'Online (Razorpay)',
    paymentStatus: 'Paid Online (Razorpay)',
    rzpOrderId: rec.rzpOrderId || '',
    rzpPaymentId: info.rzpPaymentId || '',
    paidAmount: rec.amount,
    paidAt: now
  });
  const isWallet = rec.orderData && rec.orderData.purpose === 'wallet';
  let wc = null;
  if (isWallet) wc = await creditWallet(tok, orderId, Object.assign({}, rec, { rzpPaymentId: info.rzpPaymentId || '' }));
  await db(tok, 'PATCH', 'pay_pending/' + orderId, Object.assign({ status: 'PAID', paidAt: now, rzpPaymentId: info.rzpPaymentId || '', orderData: od }, isWallet ? { walletCredit: wc && wc.ok ? 'OK' : 'FAILED' } : {}));
  return od;
}

module.exports = { DB, UID_RE, creditWallet, SITE, siteBase, KEY_ID, configured, MODE, enabledFor, rzp, sigOk, lookup, markPaid, last10, db, ID_RE, near, accessToken, sa };
