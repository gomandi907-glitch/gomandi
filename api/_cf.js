// Shared helpers for Cashfree (Vercel serverless, free). Env (set in Vercel):
//   CASHFREE_APP_ID, CASHFREE_SECRET_KEY, CASHFREE_ENV = sandbox | production
//   CASHFREE_TEST_PHONES = optional comma list of 10-digit phones allowed to pay while still in sandbox
// Underscore file = helper only (Vercel does not expose it as an endpoint).
const { accessToken, sa, DB } = require('./_fcm');

const SITE = process.env.SITE_URL || 'https://gomandi-pearl.vercel.app/';
const ENV = () => (String(process.env.CASHFREE_ENV || 'sandbox').trim().toLowerCase() === 'production' ? 'production' : 'sandbox');
const BASE = () => (ENV() === 'production' ? 'https://api.cashfree.com/pg' : 'https://sandbox.cashfree.com/pg');
const configured = () => !!(process.env.CASHFREE_APP_ID && process.env.CASHFREE_SECRET_KEY);
const last10 = (v) => { const d = String(v == null ? '' : v).replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };
const testPhones = () => String(process.env.CASHFREE_TEST_PHONES || '').split(',').map(last10).filter(Boolean);
// Online payment is open to everyone only in production; in sandbox only for the listed test phones.
const testEmails = () => String(process.env.CASHFREE_TEST_EMAILS || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
function enabledFor(phone, email) {
  if (!configured()) return false;
  if (ENV() === 'production') return true;
  const e = String(email || '').trim().toLowerCase();
  if (e && testEmails().indexOf(e) >= 0) return true;
  const p = last10(phone);
  return !!p && testPhones().indexOf(p) >= 0;
}

async function cf(path, method, body) {
  const r = await fetch(BASE() + path, {
    method: method || 'GET',
    headers: {
      'x-client-id': process.env.CASHFREE_APP_ID,
      'x-client-secret': process.env.CASHFREE_SECRET_KEY,
      'x-api-version': '2023-08-01',
      'Content-Type': 'application/json'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = {};
  try { data = await r.json(); } catch (e) { data = {}; }
  return { ok: r.ok, status: r.status, data };
}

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

const ID_RE = /^MF\d{6}$/;
const near = (a, b) => Math.abs(Number(a) - Number(b)) < 0.011;

// Turn a Cashfree order lookup into one of: PAID | PENDING | FAILED | UNPAID | CANCELLED
async function lookup(orderId, expectAmount) {
  const o = await cf('/orders/' + encodeURIComponent(orderId), 'GET');
  if (!o.ok) return { status: 'ERROR', http: o.status };
  const st = String(o.data.order_status || '').toUpperCase();
  if (st === 'PAID') {
    if (!near(o.data.order_amount, expectAmount)) return { status: 'MISMATCH', paid: Number(o.data.order_amount) };
    let payId = '';
    try {
      const p = await cf('/orders/' + encodeURIComponent(orderId) + '/payments', 'GET');
      const arr = Array.isArray(p.data) ? p.data : [];
      const ok = arr.filter((x) => String(x.payment_status).toUpperCase() === 'SUCCESS')[0];
      if (ok) payId = String(ok.cf_payment_id || '');
    } catch (e) { /* payment id is only for records */ }
    return { status: 'PAID', cfPaymentId: payId, cfOrderId: String(o.data.cf_order_id || '') };
  }
  let arr = [];
  try { const p = await cf('/orders/' + encodeURIComponent(orderId) + '/payments', 'GET'); arr = Array.isArray(p.data) ? p.data : []; } catch (e) { arr = []; }
  const pend = arr.some((x) => { const s = String(x.payment_status).toUpperCase(); return s === 'PENDING' || s === 'FLAGGED'; });
  if (pend) return { status: 'PENDING' };
  if (st === 'EXPIRED' || st === 'TERMINATED' || st === 'TERMINATION_REQUESTED') return { status: 'CANCELLED' };
  return { status: arr.length ? 'FAILED' : 'UNPAID' };
}

// Mark a pending record PAID and return the final order data (payment fields filled by the server).
async function markPaid(tok, orderId, rec, info) {
  const now = Date.now();
  const od = Object.assign({}, rec.orderData || {}, {
    paymentMethod: 'Online (Cashfree)',
    paymentStatus: 'Paid Online (Cashfree)',
    cfOrderId: info.cfOrderId || rec.cfOrderId || '',
    cfPaymentId: info.cfPaymentId || '',
    paidAmount: rec.amount,
    paidAt: now
  });
  await db(tok, 'PATCH', 'pay_pending/' + orderId, { status: 'PAID', paidAt: now, cfPaymentId: info.cfPaymentId || '', orderData: od });
  return od;
}

module.exports = { SITE, ENV, BASE, configured, last10, enabledFor, cf, db, lookup, markPaid, ID_RE, near, accessToken, sa };
