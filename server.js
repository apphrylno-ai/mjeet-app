/**
 * WIN.X.KING Server v5.0  (Supabase version)
 *
 * Render Environment variables (sirf 3 chahiye):
 *   SUPABASE_URL          = https://xxxxxxxx.supabase.co
 *   SUPABASE_SERVICE_KEY  = service_role key (Settings → API → service_role)
 *   ADMIN_PASS            = tumhara admin password
 *
 * Saari API routes pehle jaisi hi hain — admin.html mein koi change nahi chahiye.
 */

const express = require('express');
const cors    = require('cors');
const app     = express();
const PORT    = process.env.PORT || 10000;

app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '5mb' }));

// ─── SUPABASE INIT ────────────────────────────────────────
let sb = null;
let dbError = null;

(function () {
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
// DB columns snake_case hain, API camelCase (frontend ke liye same rakha)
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
  ['createdAt', 'expiry', 'userExpiry', 'activatedAt', 'lastSeen'].forEach(f => {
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

// Sirf existing code update karta hai (merge jaisa) — delete hua code wapas nahi banega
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
  '1499': { price: 1499, days: 30, locations: 4, label: 'ROYAL'   },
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
  for (let i = 0; i < 8; i++) { if (i === 4) s += '-'; s += c[Math.floor(Math.random() * c.length)]; }
  return s;
}

// ABCDEFGH aur ABCD-EFGH dono chalenge
function normalizeCode(raw) {
  if (!raw) return '';
  const str   = String(raw).trim().toUpperCase();
  const clean = str.replace(/[^A-Z0-9]/g, '');
  if (clean.length === 8) return clean.substring(0, 4) + '-' + clean.substring(4, 8);
  if (str.length === 9 && str[4] === '-') return str;
  return str;
}

function buildPrediction(today, planLabel) {
  if (!today) return null;
  const pk = PLAN_KEY[planLabel] || 'plan999';
  const pd = today[pk];
  if (!pd || !pd.locations || !pd.locations.length) return null;
  return {
    date:        today.date,
    locations:   pd.locations,
    extraSingle: planLabel === 'ROYAL' ? (today.extraSingle || []) : [],
  };
}

const _rl = {};
function rateLimit(ip, key, max, ms) {
  const k = ip + ':' + key, now = Date.now();
  if (!_rl[k] || now - _rl[k].s > ms) { _rl[k] = { c: 1, s: now }; return false; }
  return ++_rl[k].c > max;
}
setInterval(() => {
  const n = Date.now();
  Object.keys(_rl).forEach(k => { if (n - _rl[k].s > 600000) delete _rl[k]; });
}, 600000);

function getIP(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
}

// ─── HEALTH ───────────────────────────────────────────────
app.get('/', (req, res) => {
  res.json({
    ok: true,
    status: 'WIN.X.KING v5.0 (Supabase)',
    database: sb ? 'CONNECTED' : ('FAILED — ' + (dbError || 'unknown error')),
    adminPass: process.env.ADMIN_PASS ? 'SET' : 'NOT SET',
  });
});

// ─── PUBLIC: /access ──────────────────────────────────────
app.post('/access', async (req, res) => {
  if (!sb) {
    console.error('[/access] DB not connected:', dbError);
    return res.status(503).json({ ok: false, msg: 'Server config error — Admin se contact karo. DB: ' + (dbError || 'not connected') });
  }

  if (rateLimit(getIP(req), 'access', 10, 60000))
    return res.json({ ok: false, msg: 'Bahut zyada attempts. 1 min ruko.' });

  const { code, deviceId } = req.body || {};
  if (!code) return res.json({ ok: false, msg: 'Code daalo' });

  const clean = normalizeCode(code);
  console.log('[/access] Raw:', JSON.stringify(code), '→', clean, '| deviceId:', deviceId || 'none');

  if (!clean || clean.length !== 9)
    return res.json({ ok: false, msg: 'Code format galat hai — XXXX-XXXX format mein daalo' });

  try {
    const pwd = await getPwd(clean);
    console.log('[/access] DB result for', clean, ':', pwd ? 'FOUND (used=' + pwd.used + ')' : 'NOT FOUND');

    if (!pwd) return res.json({ ok: false, msg: 'Galat code — Telegram pe contact karo' });

    const now  = Date.now();
    const plan = PLANS[String(pwd.price)] || PLANS['999'];

    if (!pwd.used) {
      // Pehli baar activation
      if (pwd.expiry && pwd.expiry < now)
        return res.json({ ok: false, msg: 'Code expire ho gaya — naya lo' });

      const userExpiry = now + (pwd.days * 86400000);
      await savePwd(clean, {
        used: true, activatedAt: now, userExpiry,
        deviceId: deviceId || null, sessionActive: true, lastSeen: now,
      });
      const [today, ad] = await Promise.all([getMeta('today'), getMeta('ad')]);
      const prediction  = buildPrediction(today, plan.label);
      console.log('[/access] First activation OK:', clean, plan.label);
      return res.json({
        ok: true, daysLeft: pwd.days, plan,
        hasPrediction: !!prediction, prediction,
        ad: (ad && ad.enabled) ? ad : null,
      });
    }

    // Re-login
    if (pwd.deviceId && deviceId && pwd.deviceId !== deviceId)
      return res.json({ ok: false, msg: 'Ye code doosre phone pe use ho chuka hai. Naya lo — Telegram pe aao' });
    if (!pwd.userExpiry || pwd.userExpiry < now)
      return res.json({ ok: false, msg: 'Access expire ho gaya — naya code lo' });

    const upd = { sessionActive: true, lastSeen: now };
    if (!pwd.deviceId && deviceId) upd.deviceId = deviceId;
    await savePwd(clean, upd);

    const daysLeft    = Math.ceil((pwd.userExpiry - now) / 86400000);
    const [today, ad] = await Promise.all([getMeta('today'), getMeta('ad')]);
    const prediction  = buildPrediction(today, plan.label);
    console.log('[/access] Re-login OK:', clean, plan.label, 'daysLeft:', daysLeft);
    return res.json({
      ok: true, daysLeft, plan,
      hasPrediction: !!prediction, prediction,
      ad: (ad && ad.enabled) ? ad : null,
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
    if (!pwd || !pwd.used)           return res.json({ ok: false, msg: 'Session expire — dobara login karo' });
    if (pwd.sessionActive === false) return res.json({ ok: false, msg: 'Session expire — dobara login karo' });
    const now = Date.now();
    if (!pwd.userExpiry || pwd.userExpiry < now) return res.json({ ok: false, msg: 'Access expire ho gaya' });
    if (pwd.deviceId && deviceId && pwd.deviceId !== deviceId) return res.json({ ok: false, msg: 'Device mismatch' });
    await savePwd(clean, { lastSeen: now });
    const daysLeft    = Math.ceil((pwd.userExpiry - now) / 86400000);
    const plan        = PLANS[String(pwd.price)] || PLANS['999'];
    const [today, ad] = await Promise.all([getMeta('today'), getMeta('ad')]);
    const prediction  = buildPrediction(today, plan.label);
    return res.json({ ok: true, daysLeft, plan, hasPrediction: !!prediction, prediction, ad: (ad && ad.enabled) ? ad : null });
  } catch (e) {
    console.error('[/verify] ERROR:', e.message);
    return res.json({ ok: false });
  }
});

// ─── PUBLIC: /config — Telegram button ka link (admin se change hota hai) ───
const TG_DEFAULT = 'https://t.me/KingNUMEX';
app.get('/config', async (req, res) => {
  let tg = TG_DEFAULT;
  if (sb) {
    const m = await getMeta('tg');
    if (m && m.link) tg = m.link;
  }
  res.set('Cache-Control', 'no-store');
  res.json({ ok: true, tg });
});

// Public ad
app.get('/ad', async (req, res) => {
  const ad = await getMeta('ad');
  res.json({ ok: true, ad: (ad && ad.enabled) ? ad : null });
});

// ─── ADMIN: data ──────────────────────────────────────────
app.get('/admin/data', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false, msg: 'Password galat hai' });
  if (!sb)        return res.status(503).json({ ok: false, msg: 'DB not connected: ' + (dbError || 'unknown') });
  try {
    const { data, error } = await sb.from('wxk_passwords').select('*');
    if (error) throw new Error(error.message);
    const [today, ad, stats] = await Promise.all([getMeta('today'), getMeta('ad'), getMeta('stats')]);
    const passwords = (data || []).map(fromRow);
    const now = Date.now();
    return res.json({
      ok: true,
      passwords,
      today: today || null,
      ad: ad || null,
      sold: stats?.sold || passwords.filter(p => p.used).length,
      revenue: stats?.revenue || 0,
      active: passwords.filter(p => p.used && p.userExpiry > now).length,
    });
  } catch (e) {
    console.error('[/admin/data] ERROR:', e.message);
    return res.status(500).json({ ok: false, msg: 'DB error: ' + e.message });
  }
});

// ─── ADMIN: generate code ─────────────────────────────────
app.post('/admin/pwd', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false, msg: 'Unauthorized' });
  if (!sb)        return res.status(503).json({ ok: false, msg: 'DB not connected: ' + (dbError || 'unknown') });
  const { name = 'User', price = 999 } = req.body || {};
  const plan = PLANS[String(price)] || PLANS['999'];
  try {
    const code = genCode();
    const now  = Date.now();
    const activationWindow = 30 * 24 * 60 * 60 * 1000; // 30 din mein activate karna hoga
    const { error } = await sb.from('wxk_passwords').insert({
      code, name,
      price: plan.price, days: plan.days, label: plan.label,
      created_at: now, expiry: now + activationWindow,
      used: false, user_expiry: null, device_id: null,
      session_active: false, activated_at: null, last_seen: null,
    });
    if (error) throw new Error(error.message);
    const stats = await getMeta('stats') || { sold: 0, revenue: 0 };
    await setMeta('stats', { sold: (stats.sold || 0) + 1, revenue: (stats.revenue || 0) + plan.price });
    console.log('[/admin/pwd] Code created:', code, plan.label, '₹' + plan.price);
    res.json({ ok: true, code, price: plan.price, days: plan.days, label: plan.label, name });
  } catch (e) {
    console.error('[/admin/pwd] ERROR:', e.message);
    res.status(500).json({ ok: false, msg: 'DB error: ' + e.message });
  }
});

// ADMIN: delete code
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

// ADMIN: force logout
app.post('/admin/logout/:code', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  try {
    const code = normalizeCode(req.params.code);
    const pwd  = await getPwd(code);
    if (!pwd) return res.json({ ok: false, msg: 'Code nahi mila' });
    await savePwd(code, { sessionActive: false, deviceId: null });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ ok: false, msg: e.message });
  }
});

// ─── ADMIN: save prediction ───────────────────────────────
app.post('/admin/predict', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  if (!sb)        return res.status(503).json({ ok: false, msg: 'DB not connected' });
  const { plan299, plan599, plan999, plan1499, extraSingle } = req.body || {};
  try {
    const pred = {
      date:        new Date().toLocaleDateString('en-IN'),
      plan299:     plan299  || null,
      plan599:     plan599  || null,
      plan999:     plan999  || null,
      plan1499:    plan1499 || null,
      extraSingle: (extraSingle || []).slice(0, 4),
      savedAt:     Date.now(),
    };
    await setMeta('today', pred);
    console.log('[/admin/predict] Saved for date:', pred.date);
    res.json({ ok: true, prediction: pred });
  } catch (e) {
    console.error('[/admin/predict] ERROR:', e.message);
    res.status(500).json({ ok: false, msg: e.message });
  }
});

// ADMIN: clear prediction
app.delete('/admin/today', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  try { await delMeta('today'); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ ok: false, msg: e.message }); }
});

// ADMIN: get Telegram link
app.get('/admin/tg', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  const m = await getMeta('tg');
  res.json({ ok: true, link: (m && m.link) || TG_DEFAULT });
});

// ADMIN: save Telegram link
app.post('/admin/tg', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  if (!sb)        return res.status(503).json({ ok: false, msg: 'DB not connected' });
  let link = String((req.body && req.body.link) || '').trim();
  if (!link) return res.json({ ok: false, msg: 'Link khali hai' });
  if (/^@[A-Za-z0-9_]+$/.test(link)) link = 'https://t.me/' + link.slice(1);      // @username → link
  if (!/^https?:\/\//i.test(link)) link = 'https://' + link;
  if (link.length > 300) return res.json({ ok: false, msg: 'Link bahut lamba hai' });
  try {
    await setMeta('tg', { link, updatedAt: Date.now() });
    res.json({ ok: true, link });
  } catch (e) { res.status(500).json({ ok: false, msg: e.message }); }
});

// ADMIN: get ad
app.get('/admin/ad', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  const ad = await getMeta('ad');
  res.json({ ok: true, ad: ad || null });
});

// ADMIN: save ad
app.post('/admin/ad', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  const { enabled, text, link, label } = req.body || {};
  try {
    const ad = { enabled: !!enabled, text: text || '', link: link || '', label: label || 'Contact Karo', updatedAt: Date.now() };
    await setMeta('ad', ad);
    res.json({ ok: true, ad });
  } catch (e) { res.status(500).json({ ok: false, msg: e.message }); }
});

// ADMIN: delete ad
app.delete('/admin/ad', async (req, res) => {
  if (!auth(req)) return res.status(401).json({ ok: false });
  try { await delMeta('ad'); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ ok: false, msg: e.message }); }
});

// ─── ADMIN: debug ─────────────────────────────────────────
// Test: https://tumhara-server.onrender.com/admin/debug?p=ADMIN_PASS&code=XXXX-XXXX
app.get('/admin/debug', async (req, res) => {
  const passOk = (process.env.ADMIN_PASS && req.query.p === process.env.ADMIN_PASS) || auth(req);
  if (!passOk) return res.status(401).json({ ok: false, msg: 'Pass galat' });

  const info = {
    ok: false,
    serverVersion: 'v5.0 (Supabase)',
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
      const doc  = await getPwd(norm);
      info.codeTest = {
        input: req.query.code, normalized: norm, found: !!doc,
        data: doc ? { used: doc.used, price: doc.price, label: doc.label, days: doc.days } : null,
      };
    }
  } catch (e) {
    info.dbError2 = e.message;
    info.fix = 'Supabase → SQL Editor mein supabase.sql run karo, aur SUPABASE_SERVICE_KEY (service_role) check karo';
  }
  return res.json(info);
});

// 404
app.use((req, res) => res.status(404).json({ ok: false, msg: 'Not found' }));

app.listen(PORT, '0.0.0.0', () => {
  console.log(`WIN.X.KING v5.0 | Port:${PORT} | DB:${sb ? 'OK' : 'FAILED'} | Admin:${process.env.ADMIN_PASS ? 'SET' : 'NOT SET'}`);
});
