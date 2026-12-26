/**
 * 熊猫车机互联 · 授权服务（阿里云函数计算 FC 3.0，Node.js 事件函数 + HTTP 触发器）
 * 存储：表格存储 Tablestore（实例 panda-license，表 codes / devices）
 *
 * 对外接口（与 Cloudflare 版协议完全一致）：
 *   GET  /或 /ping        健康检查
 *   POST /activate        { code, deviceId, appVersion, buildTag } → 长期票据
 *   POST /session         { token, deviceId, buildTag } → 短期会话密钥
 *   POST /heartbeat       { token, deviceId, usageSeconds }
 *   POST /admin/codes     生成激活码（需 X-Admin-Token）
 *   GET  /admin/codes?code=XX
 *   POST /admin/verify   校验口令（App 管理入口用）
 *   POST /admin/revoke    { code }
 *   POST /admin/unbind    { code, deviceId }
 *
 * 环境变量：TOKEN_SECRET / ADMIN_TOKEN / ADMIN_PASS / OTS_ENDPOINT / OTS_INSTANCE / OTS_AK / OTS_SK
 *          可选 DENY_BUILDS / SESSION_TTL / TS_TABLE_CODES / TS_TABLE_DEVICES / OTS_FAKE=1
 */

'use strict';

const crypto = require('crypto');

const DAY = 86400;
const USE_FAKE = process.env.OTS_FAKE === '1';
const TAB_CODES = process.env.TS_TABLE_CODES || 'codes';
const TAB_DEVICES = process.env.TS_TABLE_DEVICES || 'devices';

const now = () => Math.floor(Date.now() / 1000);
const need = (name) => {
  const v = process.env[name];
  if (!v) throw new Error('缺少环境变量 ' + name);
  return v;
};
const sessionTtl = () => Number(process.env.SESSION_TTL || 1800);
const denyList = () =>
  (process.env.DENY_BUILDS || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
const buildDenied = (buildTag) => denyList().includes(String(buildTag || '').toUpperCase());

const b64u = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (str) => Buffer.from(String(str).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const hmac = (secret, message) => crypto.createHmac('sha256', secret).update(message).digest();
const equalConst = (a, b) => {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
};
const randomHex = (n = 16) => crypto.randomBytes(n).toString('hex');
const normalizeCode = (v) => String(v || '').trim().toUpperCase().replace(/\s+/g, '');

function signToken(payload) {
  const body = b64u(JSON.stringify(payload));
  return body + '.' + b64u(hmac(need('TOKEN_SECRET'), body));
}

function verifyToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  if (!equalConst(b64u(hmac(need('TOKEN_SECRET'), parts[0])), parts[1])) return null;
  try {
    const payload = JSON.parse(unb64u(parts[0]).toString('utf8'));
    if (!payload || typeof payload.exp !== 'number' || payload.exp < now()) return null;
    return payload;
  } catch (e) {
    return null;
  }
}

// ——— 表格存储 ———

let _client = null;
let _TS = null;
function ts() {
  if (!_TS) _TS = require('tablestore');
  return _TS;
}
function client() {
  if (!_client) {
    const TableStore = ts();
    _client = new TableStore.Client({
      accessKeyId: need('OTS_AK'),
      secretAccessKey: need('OTS_SK'),
      endpoint: need('OTS_ENDPOINT'),
      instancename: need('OTS_INSTANCE'),
      maxRetries: 3,
    });
  }
  return _client;
}
const call = (method, params) =>
  new Promise((resolve, reject) => {
    client()[method](params, (err, data) => (err ? reject(err) : resolve(data)));
  });

const attrMap = (row) => {
  const out = {};
  if (!row || !row.attributes) return out;
  for (const a of row.attributes) out[a.columnName] = a.columnValue;
  return out;
};
const cond = (mode) => {
  const TableStore = ts();
  return new TableStore.Condition(TableStore.RowExistenceExpectation[mode], null);
};

async function realGetCode(code) {
  const res = await call('getRow', { tableName: TAB_CODES, primaryKey: [{ code }], maxVersions: 1 });
  if (!res || !res.row || !res.row.primaryKey || !res.row.primaryKey.length) return null;
  const a = attrMap(res.row);
  return {
    code,
    seats: Number(a.seats || 0),
    expires_at: Number(a.expires_at || 0),
    status: String(a.status || ''),
    note: String(a.note || ''),
    created_at: Number(a.created_at || 0),
  };
}

async function realPutCode(rec) {
  await call('putRow', {
    tableName: TAB_CODES,
    condition: cond('EXPECT_NOT_EXIST'),
    primaryKey: [{ code: rec.code }],
    attributeColumns: [
      { seats: rec.seats },
      { expires_at: rec.expires_at },
      { status: rec.status },
      { note: rec.note },
      { created_at: rec.created_at },
    ],
  });
}

async function realSetCodeStatus(code, status) {
  await call('updateRow', {
    tableName: TAB_CODES,
    condition: cond('EXPECT_EXIST'),
    primaryKey: [{ code }],
    updateOfAttributeColumns: [{ PUT: [{ status }] }],
  });
}

async function realGetDevice(code, deviceId) {
  const res = await call('getRow', { tableName: TAB_DEVICES, primaryKey: [{ code }, { deviceId }], maxVersions: 1 });
  if (!res || !res.row || !res.row.primaryKey || !res.row.primaryKey.length) return null;
  const a = attrMap(res.row);
  return {
    code,
    deviceId,
    activated_at: Number(a.activated_at || 0),
    last_seen: Number(a.last_seen || 0),
    build_tag: String(a.build_tag || ''),
    used_seconds: Number(a.used_seconds || 0),
  };
}

async function realPutDevice(code, deviceId, rec) {
  await call('putRow', {
    tableName: TAB_DEVICES,
    condition: cond('EXPECT_NOT_EXIST'),
    primaryKey: [{ code }, { deviceId }],
    attributeColumns: [
      { activated_at: rec.activated_at },
      { last_seen: rec.last_seen },
      { build_tag: rec.build_tag },
      { used_seconds: rec.used_seconds || 0 },
    ],
  });
}

async function realUpdateDevice(code, deviceId, puts) {
  await call('updateRow', {
    tableName: TAB_DEVICES,
    condition: cond('EXPECT_EXIST'),
    primaryKey: [{ code }, { deviceId }],
    updateOfAttributeColumns: [{ PUT: [puts] }],
  });
}

async function realDeleteDevice(code, deviceId) {
  await call('deleteRow', {
    tableName: TAB_DEVICES,
    condition: cond('IGNORE'),
    primaryKey: [{ code }, { deviceId }],
  });
}

async function realListDevices(code) {
  const TableStore = ts();
  const res = await call('getRange', {
    tableName: TAB_DEVICES,
    direction: TableStore.Direction.FORWARD,
    inclusiveStartPrimaryKey: [{ code }, { deviceId: TableStore.INF_MIN }],
    exclusiveEndPrimaryKey: [{ code }, { deviceId: TableStore.INF_MAX }],
    limit: 500,
    maxVersions: 1,
  });
  return ((res && res.rows) || []).map((r) => {
    const a = attrMap(r);
    return {
      deviceId: r.primaryKey[1].value,
      activated_at: Number(a.activated_at || 0),
      last_seen: Number(a.last_seen || 0),
      build_tag: String(a.build_tag || ''),
      used_seconds: Number(a.used_seconds || 0),
    };
  });
}

// 本地自测内存假库
const fake = { codes: new Map(), devices: new Map() };
const dKey = (c, d) => c + '\u0000' + d;
const fakeStore = {
  getCode: async (code) => fake.codes.get(code) || null,
  putCode: async (rec) => {
    if (fake.codes.has(rec.code)) throw new Error('ConditionalCheckFailed');
    fake.codes.set(rec.code, rec);
  },
  setCodeStatus: async (code, status) => {
    const r = fake.codes.get(code);
    if (!r) throw new Error('ConditionalCheckFailed');
    fake.codes.set(code, Object.assign({}, r, { status }));
  },
  getDevice: async (code, deviceId) => fake.devices.get(dKey(code, deviceId)) || null,
  putDevice: async (code, deviceId, rec) => {
    if (fake.devices.has(dKey(code, deviceId))) throw new Error('ConditionalCheckFailed');
    fake.devices.set(dKey(code, deviceId), Object.assign({ code, deviceId }, rec));
  },
  updateDevice: async (code, deviceId, puts) => {
    const r = fake.devices.get(dKey(code, deviceId));
    if (!r) throw new Error('ConditionalCheckFailed');
    fake.devices.set(dKey(code, deviceId), Object.assign({}, r, puts));
  },
  deleteDevice: async (code, deviceId) => {
    fake.devices.delete(dKey(code, deviceId));
  },
  listDevices: async (code) => [...fake.devices.values()].filter((d) => d.code === code),
};

const store = USE_FAKE
  ? fakeStore
  : {
      getCode: realGetCode,
      putCode: realPutCode,
      setCodeStatus: realSetCodeStatus,
      getDevice: realGetDevice,
      putDevice: realPutDevice,
      updateDevice: realUpdateDevice,
      deleteDevice: realDeleteDevice,
      listDevices: realListDevices,
    };

// ——— 省钱用的进程内缓存 ———
// 每次心跳原本要 1 读 codes + 1 读 devices + 1 写 devices，三笔表格存储操作。
// FC 实例在存活期间（通常 5~15 分钟）完全一样，所以：代码行缓存 TTL 内不重复读，
// 设备用量先在内存累加，满 DEVICE_WRITE_GAP 才落一次盘。
const CODE_TTL = Number(process.env.CODE_CACHE_TTL || 180);
const DEVICE_WRITE_GAP = Number(process.env.DEVICE_WRITE_GAP || 900);
const codeCache = new Map();
const usageCache = new Map();
const uKey = (c, d) => c + '\u0000' + d;

async function codeRow(code) {
  const hit = codeCache.get(code);
  if (hit && hit.until > now()) return hit.row;
  const row = await store.getCode(code);
  codeCache.set(code, { row, until: now() + CODE_TTL });
  return row;
}

async function usageEntry(code, deviceId) {
  const key = uKey(code, deviceId);
  let entry = usageCache.get(key);
  if (!entry) {
    const device = await store.getDevice(code, deviceId);
    entry = { used: Number((device && device.used_seconds) || 0), lastWrite: 0, lastSeen: 0 };
    usageCache.set(key, entry);
  }
  return entry;
}

const seatCount = async (code) => (await store.listDevices(code)).length;

// ——— 业务 ———

const json = (data, status) => ({ status: status || 200, body: data });
const fail = (status, error, extra) => json(Object.assign({ ok: false, error }, extra || {}), status);

async function handleActivate(body) {
  const code = normalizeCode(body.code);
  const deviceId = String(body.deviceId || '').trim();
  if (!code) return fail(400, '缺少激活码');
  if (deviceId.length < 8 || deviceId.length > 128) return fail(400, '设备标识无效');
  if (buildDenied(body.buildTag)) return fail(403, '该版本已被停用，请更新');

  const row = await store.getCode(code);
  if (!row) return fail(404, '激活码不存在');
  if (row.status !== 'active') return fail(403, '激活码已停用');
  if (row.expires_at && row.expires_at < now()) return fail(403, '激活码已过期');

  const existing = await store.getDevice(code, deviceId);
  if (!existing) {
    const used = await seatCount(code);
    if (used >= row.seats) return fail(409, '该激活码的设备席位已用满', { seats: row.seats, used });
    await store.putDevice(code, deviceId, {
      activated_at: now(),
      last_seen: now(),
      build_tag: String(body.buildTag || ''),
      used_seconds: 0,
    });
  } else {
    await store.updateDevice(code, deviceId, { last_seen: now(), build_tag: String(body.buildTag || '') });
  }

  const used = await seatCount(code);
  // 票据本身 30 天有效（到期会静默续签）；真正到期时间以激活码的 expires_at 为准。
  const ticketExp = now() + 30 * DAY;
  const token = signToken({ c: code, d: deviceId, iat: now(), exp: ticketExp, ofu: now() + DAY });
  const licenseExp = Number(row.expires_at) || null;
  return json({
    ok: true,
    token,
    seats: row.seats,
    used,
    expiresAt: licenseExp || ticketExp,
    licenseExpiresAt: licenseExp,
    ticketExpiresAt: ticketExp,
    offlineUntil: now() + DAY,
    daysLeft: licenseExp ? Math.max(0, Math.ceil((licenseExp - now()) / DAY)) : null,
  });
}

async function handleSession(body) {
  const deviceId = String(body.deviceId || '').trim();
  const payload = verifyToken(body.token);
  if (!payload) return fail(401, '票据无效或已过期');
  if (payload.d !== deviceId) return fail(401, '票据与设备不匹配');
  if (buildDenied(body.buildTag)) return fail(403, '该版本已被停用，请更新');

  const row = await store.getCode(payload.c);
  if (!row || row.status !== 'active') return fail(403, '授权已被吊销');
  if (row.expires_at && row.expires_at < now()) return fail(403, '授权已过期');

  const device = await store.getDevice(payload.c, deviceId);
  if (!device) return fail(403, '设备未在授权列表内');

  const nonce = randomHex(16);
  const ttl = sessionTtl();
  const sessionKey = b64u(hmac(need('TOKEN_SECRET'), 'S|' + payload.c + '|' + deviceId + '|' + nonce + '|' + ttl));

  await store.updateDevice(payload.c, deviceId, { last_seen: now() });
  return json({
    ok: true, sessionKey, nonce, ttl, issuedAt: now(),
    expiresAt: Number(row.expires_at) || null,
    daysLeft: row.expires_at ? Math.max(0, Math.ceil((row.expires_at - now()) / DAY)) : null,
  });
}

async function handleHeartbeat(body) {
  const deviceId = String(body.deviceId || '').trim();
  const payload = verifyToken(body.token);
  if (!payload || payload.d !== deviceId) return fail(401, '票据无效');
  const row = await codeRow(payload.c);
  if (!row || row.status !== 'active') return fail(403, '授权已被吊销', { revoked: true });
  const add = Math.max(0, Math.min(3600, Number(body.usageSeconds) || 0));
  const entry = await usageEntry(payload.c, deviceId);
  entry.used += add;
  entry.lastSeen = now();
  // 每 15 分钟（或用量跨过 15 分钟）才落一次表格存储，心跳路径上基本不再写库。
  if (entry.lastSeen - entry.lastWrite >= DEVICE_WRITE_GAP) {
    entry.lastWrite = entry.lastSeen;
    await store.updateDevice(payload.c, deviceId, { last_seen: entry.lastSeen, used_seconds: entry.used });
  }
  return json({ ok: true, revoked: false, serverTime: now() });
}

// ——— 管理 ———

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function makeCode(prefix) {
  const chunk = (n) =>
    Array.from({ length: n }, () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('');
  const base = chunk(4) + '-' + chunk(4);
  return prefix ? prefix.toUpperCase() + '-' + base : base;
}

async function handleAdminCreate(body) {
  const count = Math.max(1, Math.min(500, Number(body.count) || 1));
  const seats = Math.max(1, Math.min(10, Number(body.seats) || 2));
  const days = Math.max(1, Math.min(3650, Number(body.days) || 365));
  const prefix = String(body.prefix || '').trim();
  const created = [];
  for (let i = 0; i < count; i++) {
    let code = makeCode(prefix);
    for (let t = 0; t < 5; t++) {
      if (!(await store.getCode(code))) break;
      code = makeCode(prefix);
    }
    await store.putCode({
      code,
      seats,
      expires_at: now() + days * DAY,
      status: 'active',
      note: String(body.note || ''),
      created_at: now(),
    });
    created.push(code);
  }
  return json({ ok: true, seats, days, codes: created });
}

async function handleAdminInspect(query) {
  const code = normalizeCode(query.code);
  if (!code) return fail(400, '缺少 code');
  const row = await store.getCode(code);
  if (!row) return fail(404, '激活码不存在');
  const devices = await store.listDevices(code);
  devices.sort((a, b) => a.activated_at - b.activated_at);
  return json({ ok: true, code: row, devices });
}

async function handleAdminRevoke(body) {
  const code = normalizeCode(body.code);
  if (!code) return fail(400, '缺少 code');
  await store.setCodeStatus(code, 'disabled');
  return json({ ok: true, code, status: 'disabled' });
}

async function handleAdminUnbind(body) {
  const code = normalizeCode(body.code);
  const deviceId = String(body.deviceId || '').trim();
  if (!code || !deviceId) return fail(400, '缺少 code 或 deviceId');
  await store.deleteDevice(code, deviceId);
  return json({ ok: true, code, deviceId, used: await seatCount(code) });
}

// ——— FC 事件适配 ———

function normalizeEvent(event) {
  let ev = event;
  if (Buffer.isBuffer(ev)) ev = JSON.parse(ev.toString('utf8'));
  if (typeof ev === 'string') ev = JSON.parse(ev);
  return ev || {};
}

function parseEvent(event) {
  event = normalizeEvent(event);
  const rc = (event && event.requestContext) || {};
  const method = String(event.httpMethod || (rc.http && rc.http.method) || rc.httpMethod || 'GET').toUpperCase();
  let path = String(event.rawPath || event.path || rc.path || '/');
  if (!path.startsWith('/')) path = '/' + path;
  const rawQuery = event.queryParameters || event.queryStringParameters || {};
  const query = {};
  for (const k of Object.keys(rawQuery)) {
    let v = rawQuery[k];
    if (Array.isArray(v)) v = v[v.length - 1];
    try {
      query[k] = decodeURIComponent(String(v));
    } catch (e) {
      query[k] = String(v);
    }
  }
  let body = {};
  const raw = event.body;
  if (raw && String(raw).trim()) {
    let text = String(raw);
    if (event.isBase64Encoded) text = Buffer.from(text, 'base64').toString('utf8');
    try {
      body = JSON.parse(text);
    } catch (e) {
      const err = new Error('BAD_JSON');
      err.code = 'BAD_JSON';
      throw err;
    }
  }
  const headers = {};
  for (const k of Object.keys(event.headers || {})) headers[String(k).toLowerCase()] = event.headers[k];
  return { method, path, query, body: body || {}, headers };
}


const ADMIN_PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>熊猫车机互联 · 授权管理</title>
<style>
body{margin:0;font:-apple-system,BlinkMacSystemFont,"PingFang SC";background:#f2f4f7;color:#1d2129}
.wrap{max-width:560px;margin:0 auto;padding:18px}
h1{font-size:19px;margin:6px 0 14px}
.card{background:#fff;border-radius:12px;padding:14px;margin-bottom:12px;box-shadow:0 1px 2px rgba(0,0,0,.06)}
label{display:block;font-size:13px;color:#4e5969;margin:8px 0 4px}
input{width:100%;box-sizing:border-box;padding:9px;border:1px solid #d9dee5;border-radius:8px;font-size:15px}
button{margin-top:12px;width:100%;padding:11px;border:0;border-radius:9px;background:#1668dc;color:#fff;font-size:16px}
button.gray{background:#e5e8ef;color:#1d2129}
pre{white-space:pre-wrap;word-break:break-all;background:#f7f8fa;border-radius:8px;padding:10px;font-size:14px;margin:10px 0 0}
.hint{font-size:12px;color:#86909c;margin-top:8px}
.row{display:flex;gap:8px}
.row>div{flex:1}
</style></head><body><div class="wrap">
<h1>授权管理</h1>
<div class="card"><label>管理口令</label><input id="token" placeholder="ADMIN_TOKEN"><button class="gray" onclick="saveToken()">保存口令</button>
<div class="hint" id="tokState"></div></div>

<div class="card"><label>生成激活码</label>
<div class="row"><div><label>数量</label><input id="count" value="1"></div>
<div><label>可绑设备数</label><input id="seats" value="3"></div></div>
<div class="row"><div><label>有效天数</label><input id="days" value="365"></div>
<div><label>前缀（可空）</label><input id="prefix" placeholder="PANDA"></div></div>
<label>备注（谁用的）</label><input id="note" placeholder="张三 / 抖音订单 123">
<button onclick="create()">生成</button><pre id="out" hidden></pre></div>

<div class="card"><label>生成离线码（断网可用）</label>
<div class="row"><div><label>设备ID</label><input id="odev" placeholder="App 授权状态里复制"></div>
<div><label>有效天数</label><input id="odays" value="30"></div></div>
<button onclick="offline()">生成离线码</button><pre id="out3" hidden></pre>
<div class="hint">离线码只对这台设备有效；有效期到就失效，发出去前后都可换新码。设备ID 在 App 里「授权状态 → 复制设备ID」处获取。</div></div>

<div class="card"><label>查激活码</label><input id="qcode" placeholder="PANDA-XXXX-XXXX">
<button class="gray" onclick="inspect()">查询绑定设备</button>
<button class="gray" onclick="revoke()">吊销这个码</button><pre id="out2" hidden></pre></div>
</div>
<script>
const $=id=>document.getElementById(id);
function tok(){return localStorage.getItem('adminToken')||''}
function saveToken(){localStorage.setItem('adminToken',$('token').value.trim());state()}
function state(){$('tokState').textContent=tok()?'口令已保存，可直接生成':'还没保存口令（每次打开都要填一次）'}
$('token').value=tok();state();
async function api(path,opt){opt=opt||{};opt.headers={'content-type':'application/json','x-admin-token':tok()};const r=await fetch(path,opt);const j=await r.json().catch(()=>({ok:false,message:r.status}));return j}
async function create(){
 const body={count:+$('count').value||1,seats:+$('seats').value||1,days:+$('days').value||365,prefix:$('prefix').value.trim(),note:$('note').value.trim()};
 const j=await api('/admin/codes',{method:'POST',body:JSON.stringify(body)});
 $('out').hidden=false;
 $('out').textContent=j.ok?('已生成 '+j.codes.length+' 个 · '+j.days+' 天 · 每码 '+j.seats+' 台\n\n'+j.codes.join('\n')):('失败：'+(j.message||j.detail||'未知'));
}
async function offline(){
 const body={deviceId:$('odev').value.trim(),days:+$('odays').value||30,seats:1};
 const j=await api('/admin/offline',{method:'POST',body:JSON.stringify(body)});
 $('out3').hidden=false;
 $('out3').textContent=j.ok?('到期：'+new Date(j.expiresAt*1000).toLocaleDateString()+'\n\n'+j.code):('失败：'+(j.error||j.message||'未知'));
}
async function inspect(){
 const c=$('qcode').value.trim();const j=await api('/admin/codes?code='+encodeURIComponent(c));
 $('out2').hidden=false;$('out2').textContent=j.ok?JSON.stringify(j,null,2):('失败：'+(j.message||'未知'));
}
async function revoke(){
 const c=$('qcode').value.trim();if(!c||!confirm('确定吊销 '+c+'？'))return;
 const j=await api('/admin/revoke',{method:'POST',body:JSON.stringify({code:c})});
 $('out2').hidden=false;$('out2').textContent=j.ok?'已吊销 '+c:('失败：'+(j.message||'未知'));
}
</script></body></html>`;


// ——— 离线码签名（Ed25519）———
// 私钥只在这台服务器上：优先读环境变量 OFFLINE_PRIV（32 字节 seed 的 base64），
// 没配则用内置的混淆副本，手机端和管理页都能直接生成，App 包内只有公钥。
const OFFLINE_SEED_OBF = [
  0x81, 0x29, 0x15, 0x50, 0x1A, 0xD4, 0xDF, 0x35, 0x7A, 0xAE, 0x8C, 0xB0, 0xFE, 0x76, 0xC8, 0x19,
  0x25, 0x2D, 0xCC, 0x38, 0x2F, 0xE8, 0x51, 0x87, 0x5A, 0xE6, 0xD3, 0xB1, 0x2D, 0xDB, 0x2F, 0x8E,
];
function offlineKeyObject() {
  const env = process.env.OFFLINE_PRIV;
  const seed = env ? Buffer.from(env, 'base64') : Buffer.from(OFFLINE_SEED_OBF.map((b) => b ^ 0x5a));
  return crypto.createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    format: 'der',
    type: 'pkcs8',
  });
}
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function b32encode(buf) {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function makeOfflineCode(deviceId, days, seats) {
  const payload = Buffer.alloc(12);
  payload[0] = 1;
  const expiresAt = now() + days * DAY;
  payload.writeUInt32BE(expiresAt >>> 0, 1);
  payload[5] = Math.max(1, Math.min(255, seats));
  crypto.createHash('sha256').update(deviceId).digest().copy(payload, 6, 0, 6);
  const sig = crypto.sign(null, payload, offlineKeyObject());
  const grouped = b32encode(Buffer.concat([payload, sig])).match(/.{1,5}/g).join('-');
  return { code: 'PD-' + grouped, expiresAt };
}

const reply = (out) => ({
  statusCode: out.status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  body: JSON.stringify(out.body),
  isBase64Encoded: false,
});

async function route(req) {
  const adminOk = () => {
    const given = String(req.headers['x-admin-token'] || '');
    if (!given) return false;
    const token = process.env.ADMIN_TOKEN || '';
    const pass = process.env.ADMIN_PASS || '';
    return (!!token && equalConst(given, token)) || (!!pass && equalConst(given, pass));
  };
  const wrap = async (fn) => {
    try {
      return await fn();
    } catch (e) {
      if (e && e.code === 'BAD_JSON') return fail(400, '请求体不是合法 JSON');
      return fail(500, '服务端异常', { detail: String((e && e.message) || e) });
    }
  };

  const p = req.path;

  if (p === '/admin/offline' && req.method === 'POST') {
    return wrap(async () => {
      if (!adminOk()) return fail(401, '管理口令不正确');
      const deviceId = String(req.body.deviceId || '').trim();
      if (deviceId.length < 8) return fail(400, '设备ID无效');
      const days = Math.max(1, Math.min(3650, Number(req.body.days) || 365));
      const seats = Math.max(1, Math.min(255, Number(req.body.seats) || 1));
      const out = makeOfflineCode(deviceId, Math.round(days), seats);
      return json({ ok: true, code: out.code, expiresAt: out.expiresAt, days: Math.round(days), seats });
    });
  }

  if (p === '/admin' && req.method === 'GET') {
    return { raw: true, status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }, body: ADMIN_PAGE };
  }
  if (p === '/' || p === '/ping') {
    return wrap(async () =>
      json({ ok: true, service: 'panda-license-fc', time: now(), store: USE_FAKE ? 'fake' : 'tablestore' })
    );
  }
  if (p === '/activate' && req.method === 'POST') return wrap(() => handleActivate(req.body));
  if (p === '/session' && req.method === 'POST') return wrap(() => handleSession(req.body));
  if (p === '/heartbeat' && req.method === 'POST') return wrap(() => handleHeartbeat(req.body));

  if (p.startsWith('/admin/')) {
    if (!adminOk()) return fail(401, '管理口令错误');
    if (p === '/admin/verify') return json({ ok: true, server: 'panda-license-fc' });
    if (p === '/admin/codes' && req.method === 'POST') return wrap(() => handleAdminCreate(req.body));
    if (p === '/admin/codes' && req.method === 'GET') return wrap(() => handleAdminInspect(req.query));
    if (p === '/admin/revoke' && req.method === 'POST') return wrap(() => handleAdminRevoke(req.body));
    if (p === '/admin/unbind' && req.method === 'POST') return wrap(() => handleAdminUnbind(req.body));
  }
  return fail(404, '未知接口');
}

exports.handler = async function (event, context) {
  let req;
  try {
    req = parseEvent(event || {});
  } catch (e) {
    return reply(fail(400, '请求体不是合法 JSON'));
  }
  const out = await route(req);
  if (out && out.raw) {
    return { statusCode: out.status, headers: out.headers, body: out.body, isBase64Encoded: false };
  }
  return reply(out);
};

exports.__test = { handleActivate, handleSession, handleHeartbeat, handleAdminCreate, handleAdminInspect, handleAdminRevoke, handleAdminUnbind, fake, route, parseEvent, reply };
