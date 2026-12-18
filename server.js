// RATHWAY backend: Node 18+ + MongoDB separate collections + auto-migration + manual UPI QR/UTR
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const mongoose = require('mongoose');

const PORT = process.env.PORT || 3000;
const SECRET = process.env.SECRET || 'dev-secret-change-me';
const DEV = process.env.DEV_OTP === '1';
const BASE = process.env.BASE_URL || `http://localhost:${PORT}`;
const MONGO_URI = process.env.MONGO_URI || '';
const CORS = process.env.CORS_ORIGIN || '*';
const KEYID = process.env.RAZORPAY_KEY_ID;
const KEYSEC = process.env.RAZORPAY_KEY_SECRET;
const ADMIN = process.env.ADMIN_KEY || '';
const UPI_ID = process.env.UPI_ID || '';
const UPI_NAME = process.env.UPI_NAME || 'RATHWAY';

let db = { users: {}, bookings: [], nid: 1001, locs: {} };
let mongoReady = false;

// Purane single-document store ka schema (sirf ek baar migrate karne ke liye)
const OldStoreSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    users: { type: mongoose.Schema.Types.Mixed, default: {} },
    bookings: { type: Array, default: [] },
    nid: { type: Number, default: 1001 },
    locs: { type: mongoose.Schema.Types.Mixed, default: {} }
  },
  { timestamps: true, minimize: false }
);
const OldStore = mongoose.models.RathwayStore || mongoose.model('RathwayStore', OldStoreSchema);

// Naye alag-alag collections
const UserModel =
  mongoose.models.RathwayUser ||
  mongoose.model(
    'RathwayUser',
    new mongoose.Schema(
      { phone: { type: String, unique: true, index: true }, data: mongoose.Schema.Types.Mixed },
      { timestamps: true }
    )
  );
const BookingModel =
  mongoose.models.RathwayBooking ||
  mongoose.model(
    'RathwayBooking',
    new mongoose.Schema(
      { id: { type: Number, unique: true, index: true }, data: mongoose.Schema.Types.Mixed },
      { timestamps: true }
    )
  );
const CounterModel =
  mongoose.models.RathwayCounter ||
  mongoose.model(
    'RathwayCounter',
    new mongoose.Schema(
      { key: { type: String, unique: true }, nid: { type: Number, default: 1001 } },
      { timestamps: true }
    )
  );
const LocationModel =
  mongoose.models.RathwayLocation ||
  mongoose.model(
    'RathwayLocation',
    new mongoose.Schema(
      { bookingId: { type: String, unique: true, index: true }, loc: mongoose.Schema.Types.Mixed },
      { timestamps: true }
    )
  );

const pendingOps = new Set();
const trackOp = (p) => {
  pendingOps.add(p);
  p.finally(() => pendingOps.delete(p));
  return p;
};

async function persistUser(phone) {
  if (!mongoReady || !db.users[phone]) return;
  return trackOp(UserModel.updateOne({ phone }, { $set: { phone, data: db.users[phone] } }, { upsert: true }));
}
async function persistBooking(bk) {
  if (!mongoReady || !bk) return;
  return trackOp(BookingModel.updateOne({ id: bk.id }, { $set: { id: bk.id, data: bk } }, { upsert: true }));
}
async function persistCounter() {
  if (!mongoReady) return;
  return trackOp(CounterModel.updateOne({ key: 'nid' }, { $set: { key: 'nid', nid: db.nid } }, { upsert: true }));
}
async function persistLocation(bookingId) {
  if (!mongoReady || !db.locs[bookingId]) return;
  return trackOp(
    LocationModel.updateOne(
      { bookingId: String(bookingId) },
      { $set: { bookingId: String(bookingId), loc: db.locs[bookingId] } },
      { upsert: true }
    )
  );
}

// Purane key: 'main' wale data ko naye collections mein ek baar copy karna
async function migrateFromOldStore() {
  const [userCount, bookingCount] = await Promise.all([
    UserModel.countDocuments(),
    BookingModel.countDocuments()
  ]);
  if (userCount > 0 || bookingCount > 0) return;

  const oldDoc = await OldStore.findOne({ key: 'main' }).lean();
  if (!oldDoc) return;

  const oldUsers = oldDoc.users && typeof oldDoc.users === 'object' ? Object.entries(oldDoc.users) : [];
  const oldBookings = Array.isArray(oldDoc.bookings) ? oldDoc.bookings : [];
  const oldLocs = oldDoc.locs && typeof oldDoc.locs === 'object' ? Object.entries(oldDoc.locs) : [];

  if (oldUsers.length === 0 && oldBookings.length === 0 && oldLocs.length === 0) return;

  console.log(`Purane RathwayStore se migration shuru: ${oldUsers.length} users, ${oldBookings.length} bookings`);
  const ops = [];
  for (const [phone, data] of oldUsers) {
    if (phone && data) {
      ops.push(UserModel.updateOne({ phone }, { $set: { phone, data } }, { upsert: true }));
    }
  }
  for (const bk of oldBookings) {
    if (bk && bk.id != null) {
      ops.push(BookingModel.updateOne({ id: Number(bk.id) }, { $set: { id: Number(bk.id), data: bk } }, { upsert: true }));
    }
  }
  for (const [bookingId, loc] of oldLocs) {
    if (bookingId && loc) {
      ops.push(
        LocationModel.updateOne(
          { bookingId: String(bookingId) },
          { $set: { bookingId: String(bookingId), loc } },
          { upsert: true }
        )
      );
    }
  }
  const maxId = oldBookings.reduce((m, b) => Math.max(m, Number(b && b.id) || 0), 1000);
  const startNid = Math.max(Number(oldDoc.nid) || 1001, maxId + 1);
  ops.push(CounterModel.updateOne({ key: 'nid' }, { $set: { key: 'nid', nid: startNid } }, { upsert: true }));

  await Promise.all(ops);
  console.log('Migration poora hua! Purana data naye collections mein surakshit hai.');
}

async function initDb() {
  if (!MONGO_URI) {
    console.warn('चेतावनी: MONGO_URI सेट नहीं है।');
    return;
  }
  await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 12000 });
  mongoReady = true;
  console.log('MongoDB Atlas जुड़ा गया (separate collections)');

  await migrateFromOldStore();

  const [users, bookings, counter, locs] = await Promise.all([
    UserModel.find({}).lean(),
    BookingModel.find({}).lean(),
    CounterModel.findOne({ key: 'nid' }).lean(),
    LocationModel.find({}).lean()
  ]);

  db.users = {};
  for (const u of users) if (u.phone && u.data) db.users[u.phone] = u.data;

  db.bookings = bookings.map((b) => b.data).filter(Boolean).sort((a, b) => a.id - b.id);
  const maxId = db.bookings.reduce((m, b) => Math.max(m, Number(b.id) || 0), 1000);
  db.nid = Math.max(counter && counter.nid ? counter.nid : 1001, maxId + 1);

  db.locs = {};
  for (const l of locs) if (l.bookingId && l.loc) db.locs[l.bookingId] = l.loc;
}

['SIGINT', 'SIGTERM'].forEach((s) =>
  process.on(s, async () => {
    await Promise.allSettled([...pendingOps]);
    process.exit(0);
  })
);

const b64 = (s) => Buffer.from(s).toString('base64url');
const sig = (s) => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const mkToken = (p) => {
  const d = b64(JSON.stringify({ p, exp: Date.now() + 30 * 864e5 }));
  return d + '.' + sig(d);
};
function authPhone(req) {
  const [d, s] = (req.headers.authorization || '').replace('Bearer ', '').split('.');
  if (!d || !s || sig(d) !== s) return null;
  try {
    const o = JSON.parse(Buffer.from(d, 'base64url'));
    return o.exp > Date.now() ? o.p : null;
  } catch (e) {
    return null;
  }
}

async function sendOtpSms(phone, code) {
  const e = encodeURIComponent;
  try {
    if (process.env.MSG91_AUTHKEY && process.env.MSG91_TEMPLATE_ID) {
      const r = await fetch(
        `https://control.msg91.com/api/v5/otp?template_id=${e(process.env.MSG91_TEMPLATE_ID)}&mobile=91${phone}&authkey=${e(process.env.MSG91_AUTHKEY)}&otp=${code}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }
      );
      return r.ok;
    }
    if (process.env.FAST2SMS_KEY) {
      const r = await fetch(
        `https://www.fast2sms.com/dev/bulkV2?authorization=${e(process.env.FAST2SMS_KEY)}&route=otp&variables_values=${code}&numbers=${phone}`
      );
      return r.ok;
    }
    if (process.env.SMS_WEBHOOK) {
      await post(process.env.SMS_WEBHOOK, {}, { phone, text: `RATHWAY OTP: ${code}` });
      return true;
    }
  } catch (x) {
    console.error('sms', x.message);
  }
  return false;
}
async function post(url, headers, body) {
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body)
    });
  } catch (e) {
    console.error('send fail', e.message);
  }
}
function notify(phone, text) {
  if (!process.env.WA_TOKEN || !process.env.WA_PHONE_ID) return console.log('[WA]', phone, text);
  const m = process.env.WA_TEMPLATE
    ? {
        type: 'template',
        template: {
          name: process.env.WA_TEMPLATE,
          language: { code: 'hi' },
          components: [{ type: 'body', parameters: [{ type: 'text', text }] }]
        }
      }
    : { type: 'text', text: { body: text } };
  return post(
    `https://graph.facebook.com/v20.0/${process.env.WA_PHONE_ID}/messages`,
    { Authorization: 'Bearer ' + process.env.WA_TOKEN },
    { messaging_product: 'whatsapp', to: '91' + phone, ...m }
  );
}

const send = (res, c, o) => {
  res.writeHead(c, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': CORS,
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS'
  });
  res.end(JSON.stringify(o));
};
const readBody = (req) =>
  new Promise((ok, no) => {
    let d = '';
    req.raw = '';
    req.on('data', (c) => {
      d += c;
      req.raw = d;
      if (d.length > 1e5) {
        no(new Error('big'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        ok(d ? JSON.parse(d) : {});
      } catch (e) {
        no(e);
      }
    });
  });

const otps = new Map(), hits = new Map(), sse = new Map();
const rate = (k, n, ms) => {
  const now = Date.now(), a = (hits.get(k) || []).filter((t) => now - t < ms);
  a.push(now);
  hits.set(k, a);
  return a.length <= n;
};
const pub = (b) => ({
  id: b.id, from: b.from, to: b.to, veh: b.veh, km: b.km, fare: b.fare, offer: b.offer, share: b.share,
  pay: b.pay, status: b.status, driver: b.driver, counter: b.counter, rating: b.rating, paid: !!b.paid,
  upiStatus: b.upiStatus || 'none', utr: b.utr || '',
  what: b.what, note: b.note, date: b.date, slot: b.slot, helper: b.helper, track: `${BASE}/t/${b.tt}`, createdAt: b.createdAt
});
const isNum = (x, max) => typeof x === 'number' && isFinite(x) && x > 0 && x <= max;

const R = [];
const route = (m, re, fn) => R.push([m, re, fn]);

route('POST', /^\/api\/otp\/send$/, async (q, r, _, b) => {
  const p = String(b.phone || '');
  if (!/^[6-9]\d{9}$/.test(p)) return send(r, 400, { error: 'सही मोबाइल नंबर डालें' });
  if (!rate('otp' + p, 3, 6e5)) return send(r, 429, { error: 'बहुत बार कोशिश की, थोड़ी देर बाद करें' });
  const code = String(crypto.randomInt(1000, 10000));
  otps.set(p, { code, exp: Date.now() + 3e5, tries: 0 });
  const ok = await sendOtpSms(p, code);
  if (!ok && !DEV) {
    otps.delete(p);
    return send(r, 503, { error: 'SMS सेवा अभी चालू नहीं है' });
  }
  send(r, 200, { ok: true, ...(DEV ? { devOtp: code } : {}) });
});

route('POST', /^\/api\/otp\/verify$/, async (q, r, _, b) => {
  const p = String(b.phone || ''), o = otps.get(p);
  if (!o || o.exp < Date.now()) return send(r, 400, { error: 'OTP खत्म हो गया' });
  if (++o.tries > 5) {
    otps.delete(p);
    return send(r, 429, { error: 'बहुत गलत कोशिशें' });
  }
  if (String(b.otp) !== o.code) return send(r, 400, { error: 'OTP गलत है' });
  otps.delete(p);
  const u = db.users[p] || (db.users[p] = { phone: p, name: String(b.name || '').slice(0, 40), driver: null, created: Date.now() });
  await persistUser(p);
  send(r, 200, { token: mkToken(p), user: u });
});

route('POST', /^\/api\/me$/, async (q, r, me, b) => {
  db.users[me].name = String(b.name || '').slice(0, 40);
  await persistUser(me);
  send(r, 200, db.users[me]);
});

route('POST', /^\/api\/driver\/register$/, async (q, r, me, b) => {
  const n = String(b.name || '').trim(), num = String(b.num || '').trim().toUpperCase();
  if (n.length < 2 || num.length < 6 || !b.veh) return send(r, 400, { error: 'नाम, गाड़ी और नंबर सही भरें' });
  db.users[me].driver = { name: n, veh: String(b.veh), num, online: false, approved: process.env.AUTO_APPROVE === '1', lat: null, lng: null };
  await persistUser(me);
  send(r, 200, db.users[me]);
});

route('POST', /^\/api\/driver\/online$/, async (q, r, me, b) => {
  const d = db.users[me].driver;
  if (!d) return send(r, 403, { error: 'पहले ड्राइवर रजिस्ट्रेशन करें' });
  if (b.online && !d.approved) return send(r, 403, { error: 'मंज़ूरी मिलने के बाद ही ऑनलाइन हों' });
  d.online = !!b.online;
  if (isNum(Math.abs(b.lat) + 1, 200)) { d.lat = b.lat; d.lng = b.lng; }
  await persistUser(me);
  send(r, 200, d);
});

route('GET', /^\/api\/nearby$/, async (q, r, me, b, u) => {
  const lat = +u.searchParams.get('lat'), lng = +u.searchParams.get('lng'), v = u.searchParams.get('veh');
  const km = (a, b2, c, d) => {
    const x = Math.PI / 180, h = Math.sin(((c - a) * x) / 2) ** 2 + Math.cos(a * x) * Math.cos(c * x) * Math.sin(((d - b2) * x) / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
  };
  const l = Object.values(db.users)
    .filter((x) => x.driver && x.driver.online && x.driver.approved && x.driver.lat != null && (!v || x.driver.veh === v))
    .map((x) => ({ name: x.driver.name, veh: x.driver.veh, km: Math.round(km(lat, lng, x.driver.lat, x.driver.lng) * 10) / 10 }))
    .sort((a, b2) => a.km - b2.km).slice(0, 10);
  send(r, 200, l);
});

route('POST', /^\/api\/bookings$/, async (q, r, me, b) => {
  if (!b.from || !b.to || !b.veh || !isNum(b.fare, 200000) || !isNum(b.km || 1, 5000)) return send(r, 400, { error: 'बुकिंग अधूरी है' });
  if (db.bookings.filter((x) => x.cust === me && x.status === 'search').length >= 5) return send(r, 429, { error: 'पहले की बुकिंग पूरी होने दें' });
  const bk = {
    id: db.nid++, tt: crypto.randomBytes(8).toString('hex'), cust: me, custName: db.users[me].name,
    from: String(b.from), to: String(b.to), veh: String(b.veh), km: b.km || 0, fare: Math.round(b.fare),
    offer: !!b.offer, share: !!b.share, what: String(b.what || '').slice(0, 60), note: String(b.note || '').slice(0, 200),
    date: String(b.date || ''), slot: String(b.slot || ''), helper: !!b.helper, pay: b.pay === 'online' ? 'online' : 'cash',
    status: 'search', driver: null, counter: 0, counterDrv: null, rating: 0, upiStatus: 'none', utr: '', createdAt: Date.now()
  };
  db.bookings.push(bk);
  await Promise.all([persistBooking(bk), persistCounter()]);
  send(r, 201, pub(bk));
});

route('GET', /^\/api\/bookings\/mine$/, async (q, r, me) =>
  send(r, 200, db.bookings.filter((x) => x.cust === me || (x.driver && x.driver.phone === me)).reverse().map((x) => ({ ...pub(x), cust: x.cust, custName: x.custName })))
);

route('GET', /^\/api\/driver\/requests$/, async (q, r, me) => {
  const d = db.users[me].driver;
  if (!d || !d.online || !d.approved) return send(r, 200, []);
  send(r, 200, db.bookings.filter((x) => x.status === 'search' && x.veh === d.veh && x.cust !== me).map((x) => ({ ...pub(x), customer: x.custName || 'ग्राहक', phone: x.cust })));
});

const rzp = async (p, body) => {
  const r = await fetch('https://api.razorpay.com/v1/' + p, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(KEYID + ':' + KEYSEC).toString('base64') }, body: JSON.stringify(body)
  });
  const j = await r.json();
  if (!r.ok) throw new Error((j.error && j.error.description) || 'पेमेंट सेवा में दिक्कत');
  return j;
};
const hmac = (sec, s) => crypto.createHmac('sha256', sec).update(s).digest('hex');
const same = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); };
async function markPaid(b, pid) {
  if (b.paid) return;
  b.paid = true; b.payId = pid;
  await persistBooking(b);
  if (b.driver) notify(b.driver.phone, `बुकिंग #${b.id}: ग्राहक ने ₹${b.fare} का भुगतान कर दिया।`);
}
const find = (me, id, who) => {
  const b = db.bookings.find((x) => x.id === +id);
  if (!b) return null;
  if (who === 'cust' && b.cust !== me) return null;
  if (who === 'drv' && !(b.driver && b.driver.phone === me)) return null;
  return b;
};
async function assign(b, d) {
  b.driver = d; b.status = 'accepted'; b.counter = 0; b.counterDrv = null;
  await persistBooking(b);
  const link = `${BASE}/t/${b.tt}`;
  notify(b.cust, `RATHWAY बुकिंग #${b.id}: ${b.from} से ${b.to}. ड्राइवर ${d.name} (${d.num}, ${d.phone}). लाइव ट्रैकिंग: ${link}`);
  notify(d.phone, `नई बुकिंग #${b.id}: ${b.from} से ${b.to}, ग्राहक ${b.cust}. ट्रैकिंग: ${link}`);
}

route('POST', /^\/api\/bookings\/(\d+)\/accept$/, async (q, r, me, _b, _u, m) => {
  const d = db.users[me].driver, b = db.bookings.find((x) => x.id === +m[1]);
  if (!d || !b) return send(r, 404, { error: 'नहीं मिला' });
  if (!d.approved) return send(r, 403, { error: 'मंज़ूरी चाहिए' });
  if (b.cust === me) return send(r, 409, { error: 'अपनी बुकिंग स्वीकार नहीं कर सकते' });
  if (b.status !== 'search' || b.veh !== d.veh) return send(r, 409, { error: 'उपलब्ध नहीं' });
  await assign(b, { name: d.name, num: d.num, phone: me });
  send(r, 200, pub(b));
});

route('POST', /^\/api\/bookings\/(\d+)\/counter$/, async (q, r, me, bd, _u, m) => {
  const d = db.users[me].driver, b = db.bookings.find((x) => x.id === +m[1]);
  if (!d || !d.approved || !b || b.status !== 'search' || b.veh !== d.veh) return send(r, 409, { error: 'भाव नहीं भेज सकते' });
  if (!isNum(bd.price, 200000)) return send(r, 400, { error: 'सही भाव लिखें' });
  b.counter = Math.round(bd.price); b.counterDrv = { name: d.name, num: d.num, phone: me };
  await persistBooking(b);
  notify(b.cust, `RATHWAY #${b.id}: ड्राइवर ${d.name} ने ₹${b.counter} का भाव भेजा है।`);
  send(r, 200, pub(b));
});

route('POST', /^\/api\/bookings\/(\d+)\/counter\/(accept|reject)$/, async (q, r, me, _b, _u, m) => {
  const b = find(me, m[1], 'cust');
  if (!b || !b.counter) return send(r, 404, { error: 'कोई भाव नहीं आया' });
  if (m[2] === 'accept') { b.fare = b.counter; b.offer = true; await assign(b, b.counterDrv); }
  else { b.counter = 0; b.counterDrv = null; await persistBooking(b); }
  send(r, 200, pub(b));
});

// Manual UPI QR + UTR routes
route('GET', /^\/api\/bookings\/(\d+)\/upi$/, async (q, r, me, _b, _u, m) => {
  const b = find(me, m[1], 'cust');
  if (!b) return send(r, 404, { error: 'बुकिंग नहीं मिली' });
  if (!UPI_ID) return send(r, 503, { error: 'UPI_ID सेट नहीं है' });
  const pn = encodeURIComponent(UPI_NAME);
  const tn = encodeURIComponent(`RATHWAY #${b.id}`);
  const upiUri = `upi://pay?pa=${encodeURIComponent(UPI_ID)}&pn=${pn}&am=${b.fare}&cu=INR&tn=${tn}`;
  send(r, 200, { upiId: UPI_ID, payeeName: UPI_NAME, amount: b.fare, upiUri, paid: !!b.paid, upiStatus: b.upiStatus || 'none', utr: b.utr || '' });
});

route('POST', /^\/api\/bookings\/(\d+)\/pay\/utr$/, async (q, r, me, bd, _u, m) => {
  const b = find(me, m[1], 'cust');
  if (!b) return send(r, 404, { error: 'बुकिंग नहीं मिली' });
  const utr = String(bd.utr || '').trim().toUpperCase();
  if (!/^[A-Z0-9]{8,22}$/.test(utr)) return send(r, 400, { error: 'सही UTR / Ref नंबर डालें' });
  const dup = db.bookings.some((x) => x.id !== b.id && String(x.utr || '').toUpperCase() === utr);
  if (dup) return send(r, 409, { error: 'यह UTR पहले से इस्तेमाल हो चुका है' });
  b.pay = 'upi_manual';
  b.utr = utr;
  b.upiStatus = 'pending';
  b.upiSubmittedAt = Date.now();
  await persistBooking(b);
  send(r, 200, { ...pub(b), utr: b.utr, upiStatus: b.upiStatus });
});

route('POST', /^\/api\/bookings\/(\d+)\/pay\/order$/, async (q, r, me, _b, _u, m) => {
  const b = find(me, m[1], 'cust');
  if (!KEYID || !KEYSEC) return send(r, 501, { error: 'ऑनलाइन पेमेंट चालू नहीं है' });
  if (!b || b.pay !== 'online' || b.paid || !['accepted', 'ontheway', 'done'].includes(b.status)) return send(r, 409, { error: 'भुगतान नहीं हो सकता' });
  try {
    const o = await rzp('orders', { amount: Math.round(b.fare * 100), currency: 'INR', receipt: 'rw' + b.id });
    b.rzp = o.id;
    await persistBooking(b);
    send(r, 200, { key: KEYID, orderId: o.id, amount: Math.round(b.fare * 100) });
  } catch (e) { send(r, 502, { error: e.message }); }
});

route('POST', /^\/api\/bookings\/(\d+)\/pay\/verify$/, async (q, r, me, bd, _u, m) => {
  const b = find(me, m[1], 'cust');
  if (!KEYSEC || !b || !b.rzp || bd.razorpay_order_id !== b.rzp) return send(r, 400, { error: 'जाँच नहीं हो सकी' });
  if (!same(hmac(KEYSEC, b.rzp + '|' + bd.razorpay_payment_id), bd.razorpay_signature)) return send(r, 400, { error: 'पुष्टि नहीं हुई' });
  await markPaid(b, bd.razorpay_payment_id);
  send(r, 200, pub(b));
});

route('POST', /^\/api\/razorpay\/webhook$/, async (q, r, _me, bd) => {
  const ws = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!ws || !same(hmac(ws, q.raw || ''), q.headers['x-razorpay-signature'] || '')) return send(r, 400, { error: 'sig' });
  const p = bd.payload && bd.payload.payment && bd.payload.payment.entity;
  if (bd.event === 'payment.captured' && p) {
    const b = db.bookings.find((x) => x.rzp === p.order_id);
    if (b) await markPaid(b, p.id);
  }
  send(r, 200, { ok: true });
});

const adm = (q, r) => {
  const k = q.headers['x-admin-key'] || '';
  if (!ADMIN) { send(r, 503, { error: 'ADMIN_KEY सेट नहीं है' }); return false; }
  if (!same(k, ADMIN)) { send(r, 401, { error: 'गलत कुंजी' }); return false; }
  return true;
};

route('GET', /^\/api\/admin\/drivers$/, async (q, r) => {
  if (!adm(q, r)) return;
  send(r, 200, Object.values(db.users).filter((u) => u.driver).map((u) => ({ phone: u.phone, ...u.driver })).sort((a, b) => a.approved - b.approved));
});

route('POST', /^\/api\/admin\/drivers\/(\d+)\/(approve|reject)$/, async (q, r, _me, _b, _u, m) => {
  if (!adm(q, r)) return;
  const u = db.users[m[1]];
  if (!u || !u.driver) return send(r, 404, { error: 'नहीं मिला' });
  u.driver.approved = m[2] === 'approve';
  if (!u.driver.approved) u.driver.online = false;
  await persistUser(m[1]);
  if (u.driver.approved) notify(m[1], 'RATHWAY: आपका ड्राइवर रजिस्ट्रेशन मंज़ूर हो गया।');
  send(r, 200, { ok: true });
});

route('GET', /^\/api\/admin\/upi-pending$/, async (q, r) => {
  if (!adm(q, r)) return;
  send(r, 200, db.bookings.filter((b) => b.upiStatus === 'pending').map((b) => ({ id: b.id, cust: b.cust, fare: b.fare, utr: b.utr, upiStatus: b.upiStatus, createdAt: b.upiSubmittedAt || b.createdAt })));
});

route('POST', /^\/api\/admin\/bookings\/(\d+)\/upi-(approve|reject)$/, async (q, r, _me, _b, _u, m) => {
  if (!adm(q, r)) return;
  const b = db.bookings.find((x) => x.id === +m[1]);
  if (!b) return send(r, 404, { error: 'बुकिंग नहीं मिली' });
  if (m[2] === 'approve') {
    await markPaid(b, b.utr || 'MANUAL_UPI');
    b.upiStatus = 'approved';
  } else {
    b.paid = false;
    b.upiStatus = 'rejected';
  }
  await persistBooking(b);
  send(r, 200, { ok: true, id: b.id, paid: !!b.paid, upiStatus: b.upiStatus });
});

const step = (from, to) => async (q, r, me, _b, _u, m) => {
  const b = find(me, m[1], 'drv');
  if (!b || b.status !== from) return send(r, 409, { error: 'अभी यह नहीं हो सकता' });
  b.status = to;
  await persistBooking(b);
  notify(b.cust, to === 'ontheway' ? `RATHWAY #${b.id}: सफ़र शुरू हो गया।` : `RATHWAY #${b.id}: सफ़र पूरा हुआ।`);
  send(r, 200, pub(b));
};
route('POST', /^\/api\/bookings\/(\d+)\/start$/, step('accepted', 'ontheway'));
route('POST', /^\/api\/bookings\/(\d+)\/end$/, step('ontheway', 'done'));

route('POST', /^\/api\/bookings\/(\d+)\/cancel$/, async (q, r, me, _b, _u, m) => {
  const b = find(me, m[1], 'cust') || find(me, m[1], 'drv');
  if (!b || !['search', 'accepted'].includes(b.status)) return send(r, 409, { error: 'रद्द नहीं हो सकती' });
  b.status = 'cancelled';
  await persistBooking(b);
  if (b.driver) notify(b.driver.phone, `बुकिंग #${b.id} रद्द हो गई।`);
  send(r, 200, pub(b));
});

route('POST', /^\/api\/bookings\/(\d+)\/rate$/, async (q, r, me, bd, _u, m) => {
  const b = find(me, m[1], 'cust'), s = Math.round(+bd.stars);
  if (!b || b.status !== 'done' || !(s >= 1 && s <= 5)) return send(r, 400, { error: 'रेटिंग नहीं दे सकते' });
  b.rating = s;
  await persistBooking(b);
  send(r, 200, pub(b));
});

route('POST', /^\/api\/bookings\/(\d+)\/location$/, async (q, r, me, bd, _u, m) => {
  const b = find(me, m[1], 'drv');
  if (!b || !['accepted', 'ontheway'].includes(b.status) || !(Math.abs(bd.lat) <= 90 && Math.abs(bd.lng) <= 180)) return send(r, 409, { error: 'लोकेशन नहीं ले सकते' });
  const l = { lat: +bd.lat, lng: +bd.lng, t: Date.now() };
  db.locs[b.id] = l;
  await persistLocation(b.id);
  (sse.get(b.tt) || []).forEach((c) => c.write(`data: ${JSON.stringify({ status: b.status, loc: l })}\n\n`));
  send(r, 200, { ok: true });
});

const trackInfo = (b) => ({ id: b.id, from: b.from, to: b.to, veh: b.veh, status: b.status, driver: b.driver && { name: b.driver.name, num: b.driver.num }, loc: db.locs[b.id] || null });
route('GET', /^\/api\/track\/(\w+)$/, async (q, r, _me, _b, _u, m) => {
  const b = db.bookings.find((x) => x.tt === m[1]);
  b ? send(r, 200, trackInfo(b)) : send(r, 404, { error: 'लिंक गलत है' });
});
route('GET', /^\/api\/track\/(\w+)\/stream$/, async (q, r, _me, _b, _u, m) => {
  const b = db.bookings.find((x) => x.tt === m[1]);
  if (!b) return send(r, 404, { error: 'लिंक गलत है' });
  r.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': CORS });
  r.write(`data: ${JSON.stringify(trackInfo(b))}\n\n`);
  const a = sse.get(b.tt) || []; a.push(r); sse.set(b.tt, a);
  q.on('close', () => sse.set(b.tt, (sse.get(b.tt) || []).filter((x) => x !== r)));
});

const PAGE = fs.readFileSync(path.join(__dirname, 'track.html'), 'utf8');
route('GET', /^\/t\/(\w+)$/, async (q, r) => { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); r.end(PAGE); });
route('GET', /^\/health$/, async (q, r) => send(r, 200, { ok: true, mongoReady, users: Object.keys(db.users).length, bookings: db.bookings.length, upiConfigured: !!UPI_ID }));

const STATIC = { '/': 'index.html', '/index.html': 'index.html', '/manifest.json': 'manifest.json', '/sw.js': 'sw.js', '/admin': 'admin.html', '/icons/icon-192.png': 'icon-192.png', '/icons/icon-512.png': 'icon-512.png' };
const MIME = { html: 'text/html; charset=utf-8', json: 'application/json', js: 'text/javascript', png: 'image/png' };
Object.keys(STATIC).forEach((u) =>
  route('GET', new RegExp('^' + u.replace(/[.\/]/g, '\\$&') + '$'), async (q, r) => {
    const f = STATIC[u];
    try {
      const d = fs.readFileSync(path.join(__dirname, f));
      r.writeHead(200, { 'Content-Type': MIME[f.split('.').pop()], 'Cache-Control': f === 'sw.js' ? 'no-cache' : 'public,max-age=300' });
      r.end(d);
    } catch (e) { send(r, 404, { error: 'फ़ाइल नहीं मिली' }); }
  })
);

const PUBLIC = /^(\/api\/otp\/|\/api\/track\/|\/t\/|\/health|\/$|\/index\.html$|\/manifest\.json$|\/sw\.js$|\/admin$|\/api\/admin\/|\/api\/razorpay\/|\/icons\/)/;
const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const u = new URL(req.url, 'http://x');
  try {
    for (const [m, re, fn] of R) {
      const mm = re.exec(u.pathname);
      if (m !== req.method || !mm) continue;
      let me = null;
      if (!PUBLIC.test(u.pathname)) {
        me = authPhone(req);
        if (!me || !db.users[me]) return send(res, 401, { error: 'पहले लॉगिन करें' });
      }
      if (!rate('ip' + req.socket.remoteAddress, 300, 6e4)) return send(r, 429, { error: 'बहुत ज़्यादा अनुरोध' });
      const body = req.method === 'POST' ? await readBody(req) : {};
      return await fn(req, res, me, body, u, mm);
    }
    send(res, 404, { error: 'नहीं मिला' });
  } catch (e) { console.error(e); send(res, 400, { error: 'गलत अनुरोध' }); }
});

async function start() {
  if (require.main === module && SECRET === 'dev-secret-change-me' && !DEV) {
    console.error('SECRET बदलना ज़रूरी है');
    process.exit(1);
  }
  try {
    await initDb();
  } catch (e) {
    console.error('MongoDB कनेक्ट नहीं हो सका:', e.message);
    if (require.main === module && MONGO_URI) process.exit(1);
  }
  if (require.main === module) {
    server.listen(PORT, () => console.log('RATHWAY backend चालू: ' + BASE));
  }
}
start();
module.exports = server;
