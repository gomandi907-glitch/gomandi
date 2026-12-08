// Vercel serverless function: gets a Mappls OAuth token (secret stays on server)
// and returns the Mappls road route so the red line sits exactly on Mappls roads.
let tok = null, tokExp = 0;

async function getToken() {
  if (tok && Date.now() < tokExp - 60000) return tok;
  const id = process.env.MAPPLS_CLIENT_ID, secret = process.env.MAPPLS_CLIENT_SECRET;
  if (!id || !secret) throw new Error('MAPPLS_CLIENT_ID / MAPPLS_CLIENT_SECRET not set');
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret });
  const r = await fetch('https://outpost.mappls.com/api/security/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  const d = await r.json().catch(() => ({}));
  if (!d.access_token) throw new Error('token failed ' + r.status);
  tok = d.access_token;
  tokExp = Date.now() + (Number(d.expires_in) || 3600) * 1000;
  return tok;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const q = req.query || {};
    const nums = ['fromLat', 'fromLng', 'toLat', 'toLng'].map(k => Number(q[k]));
    if (nums.some(n => !isFinite(n))) return res.status(400).json({ error: 'bad coordinates' });
    const [fLat, fLng, tLat, tLng] = nums;
    const profile = q.profile === 'driving' ? 'driving' : 'biking';
    const pts = fLng + ',' + fLat + ';' + tLng + ',' + tLat;
    const qs = 'overview=full&geometries=geojson&steps=false&region=ind';
    const STATIC = process.env.MAPPLS_STATIC_KEY || 'xdbjpvvzuwbxwpnxhqcibnbpgprpzgdzsomo';
    const tries = [];
    const attempts = [];
    // 1) OAuth token (only if Client ID/Secret are set in Vercel)
    if (process.env.MAPPLS_CLIENT_ID && process.env.MAPPLS_CLIENT_SECRET) {
      try {
        const token = await getToken();
        attempts.push(['oauth', 'https://route.mappls.com/route/direction/route_eta/' + profile + '/' + pts + '?' + qs + '&access_token=' + encodeURIComponent(token), { Authorization: 'bearer ' + token }]);
      } catch (e) { tries.push('oauth:' + String(e.message || e).slice(0, 40)); }
    }
    // 2) Static key, called from the server (no browser CORS problem)
    attempts.push(['static1', 'https://route.mappls.com/route/direction/route_eta/' + profile + '/' + pts + '?' + qs + '&access_token=' + encodeURIComponent(STATIC), {}]);
    attempts.push(['static2', 'https://apis.mappls.com/advancedmaps/v1/' + encodeURIComponent(STATIC) + '/route_eta/' + profile + '/' + pts + '?' + qs, {}]);
    for (const [name, url, hdr] of attempts) {
      try {
        const r = await fetch(url, { headers: Object.assign({ Accept: 'application/json' }, hdr) });
        const d = await r.json().catch(() => null);
        if (d && d.routes && d.routes[0]) return res.status(200).json(d);
        tries.push(name + ':' + r.status);
      } catch (e) { tries.push(name + ':net'); }
    }
    return res.status(502).json({ error: 'mappls route failed', detail: tries.join(',') });
  } catch (e) {
    return res.status(500).json({ error: String(e && e.message || e) });
  }
};
