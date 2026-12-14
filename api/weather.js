// GoMandii weather (Vercel serverless, free).
// GET /api/weather?lat=22.57&lon=88.36
// -> { ok, temp, feels, humidity, cond, isDay, label }   cond: sun | night | cloud | rain | storm | fog | snow
// Provider: OpenWeather if env OPENWEATHER_KEY is set, otherwise Open-Meteo (no key needed).
// Results are cached for 10 minutes per ~1 km cell so the free limits are never a problem.
const cache = new Map();
const TTL = 10 * 60 * 1000;

function condFromWmo(c) {
  if (c === 0 || c === 1) return 'sun';
  if (c === 2 || c === 3) return 'cloud';
  if (c === 45 || c === 48) return 'fog';
  if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) return 'rain';
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return 'snow';
  if (c >= 95) return 'storm';
  return 'cloud';
}
function condFromOwm(id) {
  if (id >= 200 && id < 300) return 'storm';
  if (id >= 300 && id < 600) return 'rain';
  if (id >= 600 && id < 700) return 'snow';
  if (id >= 700 && id < 800) return 'fog';
  if (id === 800 || id === 801) return 'sun';
  return 'cloud';
}
const LABEL = { sun: 'Sunny', night: 'Clear night', cloud: 'Cloudy', rain: 'Rain', storm: 'Thunderstorm', fog: 'Hazy', snow: 'Snow' };
function finish(temp, feels, humidity, cond, isDay) {
  if (cond === 'sun' && !isDay) cond = 'night';
  return { ok: true, temp: Math.round(temp), feels: Math.round(feels), humidity: Math.round(humidity), cond, isDay: !!isDay, label: LABEL[cond] || 'Cloudy' };
}

async function openMeteo(lat, lon) {
  const u = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon +
    '&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code&timezone=auto';
  const r = await fetch(u);
  if (!r.ok) throw new Error('om ' + r.status);
  const j = await r.json();
  const c = j && j.current;
  if (!c || typeof c.temperature_2m !== 'number') throw new Error('om data');
  return finish(c.temperature_2m, c.apparent_temperature, c.relative_humidity_2m, condFromWmo(Number(c.weather_code)), c.is_day === 1);
}
async function openWeather(lat, lon, key) {
  const u = 'https://api.openweathermap.org/data/2.5/weather?lat=' + lat + '&lon=' + lon + '&units=metric&appid=' + encodeURIComponent(key);
  const r = await fetch(u);
  if (!r.ok) throw new Error('ow ' + r.status);
  const j = await r.json();
  if (!j || !j.main || !j.weather || !j.weather[0]) throw new Error('ow data');
  const icon = String(j.weather[0].icon || '');
  return finish(j.main.temp, j.main.feels_like, j.main.humidity, condFromOwm(Number(j.weather[0].id)), icon.slice(-1) !== 'n');
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    const q = req.query || {};
    const lat = Number(q.lat), lon = Number(q.lon);
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return res.status(400).json({ ok: false, error: 'bad_location' });
    const key = lat.toFixed(2) + ',' + lon.toFixed(2);
    const hit = cache.get(key);
    if (hit && Date.now() - hit.t < TTL) {
      res.setHeader('Cache-Control', 'public, s-maxage=300');
      return res.status(200).json(hit.v);
    }
    const la = lat.toFixed(2), lo = lon.toFixed(2);
    let v;
    const owKey = process.env.OPENWEATHER_KEY;
    if (owKey) {
      try { v = await openWeather(la, lo, owKey); } catch (e) { v = await openMeteo(la, lo); }
    } else {
      v = await openMeteo(la, lo);
    }
    if (cache.size > 200) cache.clear();
    cache.set(key, { t: Date.now(), v });
    res.setHeader('Cache-Control', 'public, s-maxage=300');
    return res.status(200).json(v);
  } catch (e) {
    return res.status(200).json({ ok: false, error: 'unavailable' });
  }
};
