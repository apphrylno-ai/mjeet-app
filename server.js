/**
 * SK KING Server v6.0 (Supabase version)
 *
 * Render Environment variables (sirf 3 chahiye):
 *   SUPABASE_URL          = https://xxxxxxxx.supabase.co
 *   SUPABASE_SERVICE_KEY  = service_role key (Settings → API → service_role)
 *   ADMIN_PASS            = tumhara admin password
 */

const express = require('express');
const cors = require('cors');
const app = express();
const PORT = process.env.PORT || 10000;

// Safari / iOS friendly CORS
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'x-pass', 'Authorization'],
}));
app.use(express.json({ limit: '8mb' }));

// ─── SUPABASE INIT ────────────────────────────────────────
let sb = null;
let dbError = null;

(function initDb() {
  try {
    const url = (process.env.SUPABASE_URL || '').trim();
    const key = (process.env.SUPABASE_SERVICE_KEY || '').trim();
    if (!url) { dbError = 'SUPABASE_URL env var set nahi hai'; console.error('❌', dbError); return; }
    if (!key) { dbError = 'SUPABASE_SERVICE_KEY env var set nahi hai'; console.error('❌', dbError); return; }
    const { createClient } = require('@supabase/supabase-js');
    sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    console.log('✅ Supabase client ready —', url);
  } catch (e) {
    dbError = e.message;
    console.error('❌ Supabase init FAILED:', e.message);
  }
})();

// ─── ROW <-> OBJECT MAPPING ───────────────────────────────
const MAP = {
  code: 'code', name: 'name', price: 'price', days: 'days', label: 'label',
  createdAt: 'created_at', expiry: 'expiry', used: 'used', userExpiry: 'user_expiry',
  deviceId: 'device_id', sessionActive: 'session_active',
  activatedAt: 'activated_at', lastSeen: 'last_seen',
};
const REV = Object.fromEntries(Object.entries(MAP).map(([a, b]) => [b, a]));

function toRow(obj) {
  const r = {};
  for (const k of Object.keys(obj)) if (MAP[k]) r[MAP[k]] = obj[k];
  return r;
}
function fromRow(row) {
  if (!row) return null;
  const o = {};
  for (const k of Object.keys(row)) o[REV[k] || k] = row[k];
  ['createdAt', 'expiry', 'userExpiry', 'activatedAt', 'lastSeen'].forEach((f) => {
    if (o[f] !== null && o[f] !== undefined) o[f] = Number(o[f]);
  });
  return o;
}

// ─── DB HELPERS ───────────────────────────────────────────
async function getPwd(code) {
  const { data, error } = await sb.from('wxk_passwords').select('*').eq('code', code).maybeSingle();
  if (error) throw new Error(error.message);
  return fromRow(data);
}

async function savePwd(code, obj) {
  const { error } = await sb.from('wxk_passwords').update(toRow(obj)).eq('code', code);
  if (error) throw new Error(error.message);
}

async function getMeta(name) {
  try {
    const { data, error } = await sb.from('wxk_meta').select('data').eq('name', name).maybeSingle();
    if (error) throw new Error(error.message);
    return data ? data.data : null;
  } catch (e) {
    console.error('[getMeta]', name, e.message);
    return null;
  }
}

async function setMeta(name, data) {
  const { error } = await sb.from('wxk_meta').upsert({ name, data }, { onConflict: 'name' });
  if (error) throw new Error(error.message);
}

async function delMeta(name) {
  const { error } = await sb.from('wxk_meta').delete().eq('name', name);
  if (error) throw new Error(error.message);
}

// ─── PLANS ────────────────────────────────────────────────
const PLANS = {
  '299':  { price: 299,  days: 7,  locations: 2, label: 'SILVER'  },
  '599':  { price: 599,  days: 15, locations: 3, label: 'GOLD'    },
  '999':  { price: 999,  days: 30, locations: 4, label: 'DIAMOND' },
  '1499': { price: 1499, days: 30, locations: 6, label: 'ROYAL'   },
};
const PLAN_KEY = { SILVER: 'plan299', GOLD: 'plan599', DIAMOND: 'plan999', ROYAL: 'plan1499' };

// ─── HELPERS ──────────────────────────────────────────────
function auth(req) {
  const p = process.env.ADMIN_PASS;
  if (!p) { console.error('❌ ADMIN_PASS not set in Render!'); return false; }
  return req.headers['x-pass'] === p;
}

function genCode() {
  const c = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 8; i++) {
    if (i === 4) s += '-';
    s += c[Math.floor(Math.random() * c.length)];
  }
  return s;
}

function normalizeCode(raw) {
  if (!raw) return '';
  const str = String(raw).trim().toUpperCase();
  const clean = str.replace(/[^A-Z0-9]/g, '');
  if (clean.length === 8) return clean.substring(0, 4) + '-' + clean.substring(4, 8);
  if (str.length === 9 && str[4] === '-') return str;
  return str;
}

function normNum(val) {
  if (val === '' || val === null || val === undefined) return null;
  const n = parseInt(val, 10);
  if (Number.isNaN(n) || n < 0 || n > 99) return null;
  return n;
}

function normPass(p) {
  const src = p && typeof p === 'object' ? p : {};
  return {
    main: Boolean(src.main),
    single: Boolean(src.single),
    spots: Array.isArray(src.spots) ? src.spots.map(Boolean) : [],
  };
}

function sanitizeLocation(loc, maxSpots, idx) {
  const src = loc && typeof loc === 'object' ? loc : {};
  const name = String(src.name || '').trim().slice(0, 60) || ('Location ' + (idx + 1));

  // Support both new { main, single, spots } and legacy { single: [a,b], spots: [[...]] }
  let main = normNum(src.main);
  let single = normNum(src.single);
  if (main === null && Array.isArray(src.single)) {
    main = normNum(src.single[0]);
    single = normNum(src.single[1]);
  }

  let flatSpots = [];
  if (Array.isArray(src.spots)) {
    src.spots.forEach((item) => {
      if (Array.isArray(item)) item.forEach((v) => flatSpots.push(normNum(v)));
      else flatSpots.push(normNum(item));
    });
  }
  flatSpots = flatSpots.filter((v) => v !== null).slice(0, maxSpots);

  const passTag = String(src.passTag || '').trim().slice(0, 32);
  return {
    name,
    main,
    single,
    spots: flatSpots,
    passed: normPass(src.passed),
    passTag,
  };
}

function sanitizePlan(planObj, count) {
  if (!planObj || !Array.isArray(planObj.locations)) return null;
  const locations = [];
  for (let i = 0; i < count; i++) {
    locations.push(sanitizeLocation(planObj.locations[i], 2, i));
  }
  return { locations };
}

function buildPrediction(today, planLabel) {
  if (!today) return null;
  const pk = PLAN_KEY[planLabel] || 'plan999';
  const expectedCount = { plan299: 2, plan599: 3, plan999: 4, plan1499: 6 }[pk] || 4;
  const pd = today[pk];
  if (!pd || !pd.locations || !pd.locations.length) return null;
  const locations = pd.locations.slice(0, expectedCount).map((l, idx) => sanitizeLocation(l, 2, idx));
  return {
    date: today.date,
    locations,
  };
}

const _rl = {};
function rateLimit(ip, key, max, ms) {
  const k = ip + ':' + key;
  const now = Date.now();
  if (!_rl[k] || now - _rl[k].s > ms) { _rl[k] = { c: 1, s: now }; return false; }
  return ++_rl[k].c > max;
}
setInterval(() => {
  const n = Date.now();
  Object.keys(_rl).forEach((k) => { if (n - _rl[k].s > 600000) delete _rl[k]; });
}, 600000);

function getIP(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
}

const TG_DEFAULT = 'https://t.me/KingNUMEX';

function normalizeLink(raw) {
  let link = String(raw || '').trim();
  if (!link) return '';
  if (/^@[A-Za-z0-9_]+$/.test(link)) link = 'https://t.me/' + link.slice(1);
  else if (/^\+?[0-9]{10,15}$/.test(link.replace(/[\s-]/g, ''))) {
    link = 'https://wa.me/' + link.replace(/[^0-9]/g, '');
  } else if (!/^(https?:\/\/|tg:\/\/)/i.test(link)) {
    link = 'https://' + link;
  }
  return link.slice(0, 400);
}

function sanitizeFreeButtons(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (let i = 0; i < list.length && out.length < 6; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const link = normalizeLink(item.link);
    if (!link) continue;
    const type = ['tg', 'wa', 'link'].includes(item.type) ? item.type : (/wa\.me|whatsapp/i.test(link) ? 'wa' : (/t\.me|telegram/i.test(link) ? 'tg' : 'link'));
    const title = String(item.title || '').trim().slice(0, 60) || (type === 'tg' ? 'Telegram Channel Join Karo' : (type === 'wa' ? 'WhatsApp Join Karo' : 'Open Link'));
    const sub = String(item.sub || '').trim().slice(0, 90);
    out.push({ type, title, sub, link });
  }
  return out;
}

function resolveFreeButtons(freeBtnsMeta, fallbackTg) {
  if (freeBtnsMeta && Array.isArray(freeBtnsMeta.buttons)) {
    return sanitizeFreeButtons(freeBtnsMeta.buttons);
  }
  return [{
    type: 'tg',
    title: 'Telegram Channel Join Karo',
    sub: 'Free Updates & VIP Code',
    link: fallbackTg || TG_DEFAULT,
  }];
}

function cleanAd(ad) {
  if (!ad || !ad.enabled) return null;
  return {
    enabled: true,
    text: String(ad.text || '').slice(0, 300),
    link: String(ad.link || '').slice(0, 400),
    label: String(ad.label || 'Contact Karo').slice(0, 60),
    image: String(ad.image || '').slice(0, 4000000),
  };
}

// ─── HEALTH ───────────────────────────────────────────────
app.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    ok: true,
    status: 'SK KING v6.1 (Supabase)',
    database: sb ? 'CONNECTED' : ('FAILED — ' + (dbError || 'unknown error')),
    adminPass: process.env.ADMIN_PASS ? 'SET' : 'NOT SET',
  });
});

// ─── PUBLIC: /home (Free card + Free buttons + Ad + Telegram in one fast call) ───
app.get('/home', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  let tg = TG_DEFAULT;
  let free = null;
  let ad = null;
  let freeButtons = resolveFreeButtons(null, tg);
  if (sb) {
    const [tgMeta, freeMeta, adMeta, freeBtnsMeta] = await Promise.all([
      getMeta('tg'),
      getMeta('free'),
      getMeta('ad'),
      getMeta('free_buttons'),
    ]);
    if (tgMeta && tgMeta.link) tg = tgMeta.link;
    if (freeMeta && freeMeta.location) {
      free = {
        date: freeMeta.date || '',
        location: sanitizeLocation(freeMeta.location, 4, 0),
      };
    }
    ad = cleanAd(adMeta);
    freeButtons = resolveFreeButtons(freeBtnsMeta, tg);
  }
  res.json({ ok: true, tg, free, ad, freeButtons });
});

// ─── PUBLIC: /free ────────────────────────────────────────
app.get('/free', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const freeMeta = sb ? await getMeta('free') : null;
  const free = (freeMeta && freeMeta.location)
    ? { date: freeMeta.date || '', location: sanitizeLocation(freeMeta.location, 4, 0) }
    : null;
  res.json({ ok: true, free });
});

// ─── PUBLIC: /access ──────────────────────────────────────
app.post('/access', async (req, res) => {
  if (!sb) {
    console.error('[/access] DB not connected:', dbError);
    return res.status(503).json({ ok: false, msg: 'Server config error — Admin se contact karo. DB: ' + (dbError || 'not connected') });
  }

  if (rateLimit(getIP(req), 'access', 10, 60000)) {
    return res.json({ ok: false, msg: 'Bahut zyada attempts. 1 min ruko.' });
  }

  const { code, deviceId } = req.body || {};
  if (!code) return res.json({ ok: false, msg: 'Code daalo' });

  const clean = normalizeCode(code);
  if (!clean || clean.length !== 9) {
    return res.json({ ok: false, msg: 'Code format galat hai — XXXX-XXXX format mein daalo' });
  }

  try {
    const pwd = await getPwd(clean);
    if (!pwd) return res.json({ ok: false, msg: 'Galat code — Telegram pe contact karo' });

    const now = Date.now();
    const plan = PLANS[String(pwd.price)] || PLANS['999'];

    if (!pwd.used) {
      if (pwd.expiry && pwd.expiry < now) {
        return res.json({ ok: false, msg: 'Code expire ho gaya — naya lo' });
      }
      const userExpiry = now + (pwd.days * 86400000);
      await savePwd(clean, {
        used: true,
        activatedAt: now,
        userExpiry,
        deviceId: deviceId || null,
        sessionActive: true,
        lastSeen: now,
      });
      const [today, adMeta, tgMeta] = await Promise.all([getMeta('today'), getMeta('ad'), getMeta('tg')]);
      const prediction = buildPrediction(today, plan.label);
      return res.json({
        ok: true,
        daysLeft: pwd.days,
        plan,
        hasPrediction: !!prediction,
        prediction,
        ad: cleanAd(adMeta),
        tg: (tgMeta && tgMeta.link) || TG_DEFAULT,
      });
    }

    if (pwd.deviceId && deviceId && pwd.deviceId !== deviceId) {
      return res.json({ ok: false, msg: 'Ye code doosre phone pe use ho chuka hai. Naya lo — Telegram pe aao' });
    }
    if (!pwd.userExpiry || pwd.userExpiry < now) {
      return res.json({ ok: false, msg: 'Access expire ho gaya — naya code lo' });
    }

    const upd = { sessionActive: true, lastSeen: now };
    if (!pwd.deviceId && deviceId) upd.deviceId = deviceId;
    await savePwd(clean, upd);

    const daysLeft = Math.ceil((pwd.userExpiry - now) / 86400000);
    const [today, adMeta, tgMeta] = await Promise.all([getMeta('today'), getMeta('ad'), getMeta('tg')]);
    const prediction = buildPrediction(today, plan.label);
    return res.json({
      ok: true,
      daysLeft,
      plan,
      hasPrediction: !!prediction,
      prediction,
      ad: cleanAd(adMeta),
      tg: (tgMeta && tgMeta.link) || TG_DEFAULT,
    });
  } catch (e) {
    console.error('[/access] DB ERROR for', clean, '→', e.message);
    return res.status(500).json({ ok: false, msg: 'Server error: ' + e.message });
  }
});

// ─── PUBLIC: /verify ──────────────────────────────────────
app.post('/verify', async (req, res) => {
  if (!sb) return res.json({ ok: false });
  const { code, deviceId } = req.body || {};
  if (!code) return res.json({ ok: false });

  const clean = normalizeCode(code);
  try {
    const pwd = await getPwd(clean);
    if (!pwd || !pwd.used) return res.json({ ok: false, msg: 'Session expire — dobara login karo' });
    if (pwd.sessionActive === false) return res.json({ ok: false, msg: 'Session expire — dobara login karo' });
    const now = Date.now();
    if (!pwd.userExpiry || pwd.userExpiry < now) return res.json({ ok: false, msg: 'Access expire ho gaya' });
    if (pwd.deviceId && deviceId && pwd.deviceId !== deviceId) return res.json({ ok: false, msg: 'Device mismatch' });

    await savePwd(clean, { lastSeen: now });
    const daysLeft = Math.ceil((pwd.userExpiry - now) / 86400000);
    const plan = PLANS[String(pwd.price)] || PLANS['999'];
    const [today, adMeta, tgMeta] = await Promise.all([getMeta('today'), getMeta('ad'), getMeta('tg')]);
    const prediction = buildPrediction(today, plan.label);
    return res.json({
      ok: true,
      daysLeft,
      plan,
      hasPrediction: !!prediction,
      prediction,
      ad: cleanAd(adMeta),
      tg: (tgMeta && tgMeta.link) || TG_DEFAULT,
    });
  } catch (e) {
    console.error('[/verify] ERROR:', e.message);
    return res.json({ ok: false });
  }
});

// ─── PUBLIC: /config & /ad ────────────────────────────────
app.get('/config', async (req, res) => {
  let tg = TG_DEFAULT;
  if (sb) {
    const m = await getMeta('tg');
    if (m && m.link) tg = m.link;
  }
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, tg });
});

app.get('/ad', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const ad = sb ? await getMeta('ad') : null;
  res.json({ ok: true, ad: cleanAd(ad) });
});

// ─── ADMIN: data ──────────────────────────────────────────
app.get('/admin/data', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!auth(req)) return res.status(401).json({ ok: false, msg: 'Password galat hai' });
  if (!sb) return res.status(503).json({ ok: false, msg: 'DB not connected: ' + (dbError || 'unknown') });
  try {
    const { data, error } = await sb.from('wxk_passwords').select('*');
    if (error) throw new Error(error.message);
    const [today, free, ad, stats, tg, freeBtnsMeta] = await Promise.all([
      getMeta('today'),
      getMeta('free'),
      getMeta('ad'),
      getMeta('stats'),
      getMeta('tg'),
      getMeta('free_buttons'),
    ]);
    const passwords = (data || []).map(fromRow);
    const now = Date.now();
    const vipTg = (tg && tg.link) || TG_DEFAULT;
    return res.json({
      ok: true,
      passwords,
      today: today || null,
      free: free || null,
      ad: ad || null,
      tg: vipTg,
      freeButtons: resolveFreeButtons(freeBtnsMeta, vipTg),
      sold: stats?.sold || passwords.filter((p) => p.used).length,
      revenue: stats?.revenue || 0,
      active: passwords.filter((p) => p.used && p.userExpiry > now).length,
    });
  } catch (e) {
    console.error('[/admin/data] ERROR:', e.message);
    return res.status(500).json({ ok: false, msg: 'DB error: ' + e.message });
  }
});

// ─── ADMIN: generate / delete / force-logout code ─────────
app.post('/admin/pwd', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false, msg: 'Unauthorized' });
  if (!sb) return res.status(503).json({ ok: false, msg: 'DB not connected: ' + (dbError || 'unknown') });
  const { name = 'User', price = 999 } = req.body || {};
  const plan = PLANS[String(price)] || PLANS['999'];
  try {
    const code = genCode();
    const now = Date.now();
    const activationWindow = 30 * 24 * 60 * 60 * 1000;
    const { error } = await sb.from('wxk_passwords').insert({
      code,
      name,
      price: plan.price,
      days: plan.days,
      label: plan.label,
      created_at: now,
      expiry: now + activationWindow,
      used: false,
      user_expiry: null,
      device_id: null,
      session_active: false,
      activated_at: null,
      last_seen: null,
    });
    if (error) throw new Error(error.message);
    const stats = (await getMeta('stats')) || { sold: 0, revenue: 0 };
    await setMeta('stats', { sold: (stats.sold || 0) + 1, revenue: (stats.revenue || 0) + plan.price });
    res.json({ ok: true, code, price: plan.price, days: plan.days, label: plan.label, name });
  } catch (e) {
    console.error('[/admin/pwd] ERROR:', e.message);
    res.status(500).json({ ok: false, msg: 'DB error: ' + e.message });
  }
});

app.delete('/admin/pwd/:code', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  try {
    const { error } = await sb.from('wxk_passwords').delete().eq('code', normalizeCode(req.params.code));
    if (error) throw new Error(error.message);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, msg: e.message });
  }
});

app.post('/admin/logout/:code', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  try {
    const code = normalizeCode(req.params.code);
    const pwd = await getPwd(code);
    if (!pwd) return res.json({ ok: false, msg: 'Code nahi mila' });
    await savePwd(code, { sessionActive: false, deviceId: null });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, msg: e.message });
  }
});

// ─── ADMIN: save/clear FREE page card (6 numbers total: 1 Main + 1 Single + 4 Spot) ───
app.post('/admin/free', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  if (!sb) return res.status(503).json({ ok: false, msg: 'DB not connected' });
  const { location } = req.body || {};
  try {
    const free = {
      date: new Date().toLocaleDateString('en-IN'),
      location: sanitizeLocation(location, 4, 0),
      savedAt: Date.now(),
    };
    await setMeta('free', free);
    res.json({ ok: true, free });
  } catch (e) {
    res.status(500).json({ ok: false, msg: e.message });
  }
});

app.delete('/admin/free', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  try { await delMeta('free'); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ ok: false, msg: e.message }); }
});

// ─── ADMIN: save/clear VIP prediction (4 numbers per loc; 1499 = 6 locations) ───
app.post('/admin/predict', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  if (!sb) return res.status(503).json({ ok: false, msg: 'DB not connected' });
  const { plan299, plan599, plan999, plan1499 } = req.body || {};
  try {
    const pred = {
      date: new Date().toLocaleDateString('en-IN'),
      plan299: sanitizePlan(plan299, 2),
      plan599: sanitizePlan(plan599, 3),
      plan999: sanitizePlan(plan999, 4),
      plan1499: sanitizePlan(plan1499, 6),
      savedAt: Date.now(),
    };
    await setMeta('today', pred);
    res.json({ ok: true, prediction: pred });
  } catch (e) {
    console.error('[/admin/predict] ERROR:', e.message);
    res.status(500).json({ ok: false, msg: e.message });
  }
});

app.delete('/admin/today', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  try { await delMeta('today'); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ ok: false, msg: e.message }); }
});

// ─── ADMIN: VIP Telegram link & Free Page Buttons ─────────
app.get('/admin/tg', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!auth(req)) return res.status(401).json({ ok: false });
  const m = await getMeta('tg');
  res.json({ ok: true, link: (m && m.link) || TG_DEFAULT });
});

app.post('/admin/tg', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  if (!sb) return res.status(503).json({ ok: false, msg: 'DB not connected' });
  const link = normalizeLink(req.body && req.body.link);
  if (!link) return res.json({ ok: false, msg: 'Link khali hai' });
  if (link.length > 300) return res.json({ ok: false, msg: 'Link bahut lamba hai' });
  try {
    await setMeta('tg', { link, updatedAt: Date.now() });
    res.json({ ok: true, link });
  } catch (e) { res.status(500).json({ ok: false, msg: e.message }); }
});

app.post('/admin/free-buttons', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  if (!sb) return res.status(503).json({ ok: false, msg: 'DB not connected' });
  const rawButtons = req.body && req.body.buttons;
  const buttons = sanitizeFreeButtons(rawButtons);
  try {
    await setMeta('free_buttons', { buttons, updatedAt: Date.now() });
    res.json({ ok: true, buttons });
  } catch (e) { res.status(500).json({ ok: false, msg: e.message }); }
});

// ─── ADMIN: Ad (with optional banner image) ───────────────
app.get('/admin/ad', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!auth(req)) return res.status(401).json({ ok: false });
  const ad = await getMeta('ad');
  res.json({ ok: true, ad: ad || null });
});

app.post('/admin/ad', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  const { enabled, text, link, label, image } = req.body || {};
  try {
    const img = String(image || '').trim();
    if (img && !/^https?:\/\//i.test(img) && !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(img)) {
      return res.json({ ok: false, msg: 'Invalid image URL/format' });
    }
    const ad = {
      enabled: !!enabled,
      text: String(text || '').slice(0, 300),
      link: String(link || '').slice(0, 400),
      label: String(label || 'Contact Karo').slice(0, 60),
      image: img.slice(0, 4000000),
      updatedAt: Date.now(),
    };
    await setMeta('ad', ad);
    res.json({ ok: true, ad });
  } catch (e) { res.status(500).json({ ok: false, msg: e.message }); }
});

app.delete('/admin/ad', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  try { await delMeta('ad'); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ ok: false, msg: e.message }); }
});

// ─── ADMIN: debug ─────────────────────────────────────────
app.get('/admin/debug', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const passOk = (process.env.ADMIN_PASS && req.query.p === process.env.ADMIN_PASS) || auth(req);
  if (!passOk) return res.status(401).json({ ok: false, msg: 'Pass galat' });

  const info = {
    ok: false,
    serverVersion: 'v6.0 (SK KING · Supabase)',
    database: sb ? 'CONNECTED' : ('FAILED — ' + (dbError || 'unknown')),
    adminPass: process.env.ADMIN_PASS ? 'SET' : 'NOT SET',
    dbError: dbError || null,
  };
  if (!sb) return res.json(info);

  try {
    await setMeta('_debug', { ts: Date.now() });
    const { count, error } = await sb.from('wxk_passwords').select('*', { count: 'exact', head: true });
    if (error) throw new Error(error.message);
    info.ok = true;
    info.dbWrite = 'OK';
    info.totalCodes = count;

    if (req.query.code) {
      const norm = normalizeCode(req.query.code);
      const doc = await getPwd(norm);
      info.codeTest = {
        input: req.query.code,
        normalized: norm,
        found: !!doc,
        data: doc ? { used: doc.used, price: doc.price, label: doc.label, days: doc.days } : null,
      };
    }
  } catch (e) {
    info.dbError2 = e.message;
  }
  return res.json(info);
});

app.use((req, res) => res.status(404).json({ ok: false, msg: 'Not found' }));

app.listen(PORT, '0.0.0.0', () => {
  console.log(`SK KING v6.0 | Port:${PORT} | DB:${sb ? 'OK' : 'FAILED'} | Admin:${process.env.ADMIN_PASS ? 'SET' : 'NOT SET'}`);
});
