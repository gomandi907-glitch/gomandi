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


const fcache = new Map();
const LABEL_WMO = (c, day) => {
  if (c === 0) return day ? 'Sunny' : 'Clear night';
  if (c === 1) return day ? 'Mostly sunny' : 'Mostly clear';
  if (c === 2) return 'Partly cloudy';
  if (c === 3) return 'Cloudy';
  if (c === 45 || c === 48) return 'Fog';
  if (c >= 51 && c <= 57) return 'Drizzle';
  if (c >= 61 && c <= 67) return 'Rain';
  if (c >= 71 && c <= 77) return 'Snow';
  if (c >= 80 && c <= 82) return 'Showers';
  if (c === 85 || c === 86) return 'Snow showers';
  if (c >= 95) return 'Thunderstorm';
  return 'Cloudy';
};
function aqiLabel(a) {
  if (a <= 50) return 'Good';
  if (a <= 100) return 'Moderate';
  if (a <= 150) return 'Unhealthy for sensitive groups';
  if (a <= 200) return 'Unhealthy';
  if (a <= 300) return 'Very unhealthy';
  return 'Hazardous';
}
async function fullForecast(lat, lon) {
  const base = 'https://api.open-meteo.com/v1/forecast?latitude=' + lat + '&longitude=' + lon + '&timezone=auto&forecast_days=8' +
    '&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m,wind_direction_10m,surface_pressure,precipitation,cloud_cover,uv_index,visibility,dew_point_2m,wind_gusts_10m' +
    '&hourly=temperature_2m,precipitation_probability,weather_code,is_day' +
    '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,sunrise,sunset,uv_index_max';
  const aqUrl = 'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' + lat + '&longitude=' + lon + '&current=us_aqi,pm2_5,pm10&timezone=auto';
  const [r, ar] = await Promise.all([fetch(base), fetch(aqUrl).catch(() => null)]);
  if (!r.ok) throw new Error('om ' + r.status);
  const j = await r.json();
  const c = j && j.current;
  if (!c || typeof c.temperature_2m !== 'number') throw new Error('om data');
  const out = finish(c.temperature_2m, c.apparent_temperature, c.relative_humidity_2m, condFromWmo(Number(c.weather_code)), c.is_day === 1);
  out.label = LABEL_WMO(Number(c.weather_code), c.is_day === 1);
  out.wind = Math.round(c.wind_speed_10m || 0);
  out.windDir = Math.round(c.wind_direction_10m || 0);
  out.pressure = Math.round(c.surface_pressure || 0);
  out.rainNow = Number(c.precipitation || 0);
  out.code = Number(c.weather_code);
  out.cloud = Math.round(Number(c.cloud_cover || 0));
  out.uv = Math.round(Number(c.uv_index || 0) * 10) / 10;
  out.vis = typeof c.visibility === 'number' ? Math.round(c.visibility / 100) / 10 : null;
  out.dew = typeof c.dew_point_2m === 'number' ? Math.round(c.dew_point_2m) : null;
  out.gust = Math.round(Number(c.wind_gusts_10m || 0));
  out.tz = j.timezone || '';
  out.now = c.time || '';
  const h = j.hourly || {}, hh = [];
  if (h.time) {
    let start = h.time.findIndex(t => t >= (c.time || '').slice(0, 13));
    if (start < 0) start = 0;
    for (let i = start; i < Math.min(start + 24, h.time.length); i++) {
      const day = h.is_day ? h.is_day[i] === 1 : true;
      const cond = condFromWmo(Number(h.weather_code[i]));
      hh.push({ t: h.time[i], temp: Math.round(h.temperature_2m[i]), pop: Math.round(h.precipitation_probability ? h.precipitation_probability[i] || 0 : 0), cond: (cond === 'sun' && !day) ? 'night' : cond, isDay: day });
    }
  }
  out.hourly = hh;
  const d = j.daily || {}, dd = [];
  if (d.time) {
    for (let i = 0; i < Math.min(7, d.time.length); i++) {
      dd.push({ date: d.time[i], max: Math.round(d.temperature_2m_max[i]), min: Math.round(d.temperature_2m_min[i]), pop: Math.round(d.precipitation_probability_max ? d.precipitation_probability_max[i] || 0 : 0), rainMm: Math.round((d.precipitation_sum ? d.precipitation_sum[i] || 0 : 0) * 10) / 10, cond: condFromWmo(Number(d.weather_code[i])), label: LABEL_WMO(Number(d.weather_code[i]), true), sunrise: d.sunrise ? d.sunrise[i] : '', sunset: d.sunset ? d.sunset[i] : '', uv: Math.round((d.uv_index_max ? d.uv_index_max[i] || 0 : 0) * 10) / 10 });
    }
  }
  out.daily = dd;
  try {
    if (ar && ar.ok) {
      const aj = await ar.json();
      if (aj && aj.current && typeof aj.current.us_aqi === 'number') {
        out.aqi = Math.round(aj.current.us_aqi);
        out.aqiLabel = aqiLabel(out.aqi);
        out.pm25 = Math.round(aj.current.pm2_5 || 0);
        out.pm10 = Math.round(aj.current.pm10 || 0);
      }
    }
  } catch (e) { /* air quality is optional */ }
  return out;
}
async function searchCity(name) {
  const u = 'https://geocoding-api.open-meteo.com/v1/search?name=' + encodeURIComponent(name) + '&count=8&language=en&format=json';
  const r = await fetch(u);
  if (!r.ok) throw new Error('geo ' + r.status);
  const j = await r.json();
  return (j.results || []).map(x => ({ name: x.name, region: x.admin1 || '', country: x.country || '', lat: x.latitude, lon: x.longitude }));
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    const q = req.query || {};
    if (typeof q.q === 'string' && q.q.trim()) {
      const name = q.q.trim().slice(0, 60);
      const results = await searchCity(name);
      res.setHeader('Cache-Control', 'public, s-maxage=3600');
      return res.status(200).json({ ok: true, results });
    }
    const lat = Number(q.lat), lon = Number(q.lon);
    if (!isFinite(lat) || !isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return res.status(400).json({ ok: false, error: 'bad_location' });
    if (String(q.full) === '1') {
      const fk = lat.toFixed(2) + ',' + lon.toFixed(2);
      const fh = fcache.get(fk);
      if (fh && Date.now() - fh.t < TTL) { res.setHeader('Cache-Control', 'public, s-maxage=300'); return res.status(200).json(fh.v); }
      const fv = await fullForecast(lat.toFixed(2), lon.toFixed(2));
      if (fcache.size > 200) fcache.clear();
      fcache.set(fk, { t: Date.now(), v: fv });
      res.setHeader('Cache-Control', 'public, s-maxage=300');
      return res.status(200).json(fv);
    }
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
