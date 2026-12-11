// Shared helpers for push (Vercel serverless, free). Env: FIREBASE_SERVICE_ACCOUNT (already set for notify-order).
const crypto = require('crypto');
const DB = (process.env.FIREBASE_DB_URL || 'https://mandigomart-default-rtdb.firebaseio.com').replace(/\/+$/, '');
let cached = { t: 0, exp: 0 };
const b64u = (x) => Buffer.from(x).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  if (cached.t && cached.exp - 60 > now) return cached.t;
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64u(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const sig = crypto.createSign('RSA-SHA256').update(head + '.' + claim).sign(sa.private_key);
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + encodeURIComponent(head + '.' + claim + '.' + b64u(sig)) });
  const j = await r.json();
  if (!j.access_token) throw new Error('token: ' + JSON.stringify(j).slice(0, 200));
  cached = { t: j.access_token, exp: now + (j.expires_in || 3600) };
  return cached.t;
}
async function rtdb(tok, method, path, body) {
  const r = await fetch(DB + '/' + path + '.json', { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return r.status === 200 ? r.json() : null;
}
function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}
function parse(req) { let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } } return b || {}; }
function sa() { return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}'); }
function hashTok(t) { return 'u' + crypto.createHash('sha1').update(String(t)).digest('hex').slice(0, 20); }
module.exports = { accessToken, rtdb, cors, parse, sa, hashTok, DB };
