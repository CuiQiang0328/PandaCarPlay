/**
 * 熊猫车机互联 · 授权服务（Cloudflare Worker + D1）
 *
 * 三个客户端接口：
 *   POST /activate   激活码换长期票据（绑定设备）
 *   POST /session    起流前换短期会话密钥（可吊销、可拉黑版本）
 *   POST /heartbeat  使用中续期/上报
 *
 * 管理接口（需请求头 X-Admin-Token）：
 *   POST /admin/codes    批量生成激活码
 *   GET  /admin/codes    查询某个码的绑定情况
 *   POST /admin/revoke   吊销激活码
 *   POST /admin/unbind   解绑某台设备
 *
 * 环境变量（wrangler secret put）：
 *   TOKEN_SECRET  票据签名密钥（务必随机长串）
 *   ADMIN_TOKEN   管理接口口令
 *   DENY_BUILDS   可选，逗号分隔的 buildTag 黑名单（就是你打包时算的代码段摘要或版本号）
 */

const enc = new TextEncoder();
const dec = new TextDecoder();
const DAY = 86400;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

const fail = (status, error, extra = {}) => json({ ok: false, error, ...extra }, status);
const now = () => Math.floor(Date.now() / 1000);

function b64u(bytes) {
  let s = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64u(text) {
  const pad = text.length % 4 === 0 ? '' : '='.repeat(4 - text.length % 4);
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

async function signToken(secret, payload) {
  const body = b64u(enc.encode(JSON.stringify(payload)));
  return body + '.' + b64u(await hmac(secret, body));
}

function equalConst(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyToken(secret, token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2) return null;
  const expected = b64u(await hmac(secret, parts[0]));
  if (!equalConst(expected, parts[1])) return null;
  try {
    const payload = JSON.parse(dec.decode(unb64u(parts[0])));
    if (!payload || typeof payload.exp !== 'number' || payload.exp < now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function randomHex(bytes = 16) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (b) => b.toString(16).padStart(2, '0')).join('');
}

function normalizeCode(value) {
  return String(value || '').trim().toUpperCase().replace(/\s+/g, '');
}

function buildDenied(env, buildTag) {
  const list = (env.DENY_BUILDS || '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  if (!list.length) return false;
  return list.includes(String(buildTag || '').toUpperCase());
}

async function readCode(db, code) {
  return db.prepare('SELECT code, seats, expires_at, status FROM codes WHERE code = ?').bind(code).first();
}

async function seatCount(db, code) {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM devices WHERE code = ?').bind(code).first();
  return Number(row && row.n) || 0;
}

/** 激活：一个码只能绑 N 台设备，票据有效期内的离线宽限由 ofu 控制 */
async function handleActivate(env, body) {
  const code = normalizeCode(body.code);
  const deviceId = String(body.deviceId || '').trim();
  if (!code) return fail(400, '缺少激活码');
  if (deviceId.length < 8 || deviceId.length > 128) return fail(400, '设备标识无效');
  if (buildDenied(env, body.buildTag)) return fail(403, '该版本已被停用，请更新');

  const row = await readCode(env.DB, code);
  if (!row) return fail(404, '激活码不存在');
  if (row.status !== 'active') return fail(403, '激活码已停用');
  if (row.expires_at && row.expires_at < now()) return fail(403, '激活码已过期');

  const existing = await env.DB.prepare('SELECT device_id FROM devices WHERE code = ? AND device_id = ?')
    .bind(code, deviceId).first();
  if (!existing) {
    const used = await seatCount(env.DB, code);
    if (used >= row.seats) return fail(409, '该激活码的设备席位已用满', { seats: row.seats, used });
    await env.DB.prepare('INSERT INTO devices (code, device_id, activated_at, last_seen, build_tag) VALUES (?, ?, ?, ?, ?)')
      .bind(code, deviceId, now(), now(), String(body.buildTag || '')).run();
  } else {
    await env.DB.prepare('UPDATE devices SET last_seen = ?, build_tag = ? WHERE code = ? AND device_id = ?')
      .bind(now(), String(body.buildTag || ''), code, deviceId).run();
  }

  const used = await seatCount(env.DB, code);
  const token = await signToken(env.TOKEN_SECRET, {
    c: code, d: deviceId, iat: now(), exp: now() + 30 * DAY, ofu: now() + DAY,
  });
  return json({ ok: true, token, seats: row.seats, used, expiresAt: now() + 30 * DAY, offlineUntil: now() + DAY });
}

/** 起流前换会话密钥：吊销、席位、版本黑名单都在这里兜底 */
async function handleSession(env, body) {
  const deviceId = String(body.deviceId || '').trim();
  const payload = await verifyToken(env.TOKEN_SECRET, body.token);
  if (!payload) return fail(401, '票据无效或已过期');
  if (payload.d !== deviceId) return fail(401, '票据与设备不匹配');
  if (buildDenied(env, body.buildTag)) return fail(403, '该版本已被停用，请更新');

  const row = await readCode(env.DB, payload.c);
  if (!row || row.status !== 'active') return fail(403, '授权已被吊销');
  if (row.expires_at && row.expires_at < now()) return fail(403, '授权已过期');

  const device = await env.DB.prepare('SELECT device_id FROM devices WHERE code = ? AND device_id = ?')
    .bind(payload.c, deviceId).first();
  if (!device) return fail(403, '设备未在授权列表内');

  const nonce = randomHex(16);
  const ttl = 1800;
  const sessionKey = b64u(await hmac(env.TOKEN_SECRET, `S|${payload.c}|${deviceId}|${nonce}|${ttl}`));

  await env.DB.prepare('UPDATE devices SET last_seen = ? WHERE code = ? AND device_id = ?')
    .bind(now(), payload.c, deviceId).run();

  return json({ ok: true, sessionKey, nonce, ttl, issuedAt: now() });
}

/** 心跳：用于在线状态与使用时长统计，同时告知客户端授权是否已失效 */
async function handleHeartbeat(env, body) {
  const deviceId = String(body.deviceId || '').trim();
  const payload = await verifyToken(env.TOKEN_SECRET, body.token);
  if (!payload || payload.d !== deviceId) return fail(401, '票据无效');
  const row = await readCode(env.DB, payload.c);
  if (!row || row.status !== 'active') return fail(403, '授权已被吊销', { revoked: true });
  await env.DB.prepare('UPDATE devices SET last_seen = ?, used_seconds = used_seconds + ? WHERE code = ? AND device_id = ?')
    .bind(now(), Math.max(0, Math.min(3600, Number(body.usageSeconds) || 0)), payload.c, deviceId).run();
  return json({ ok: true, revoked: false, serverTime: now() });
}

// ——— 管理接口 ———

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function makeCode(prefix) {
  const chunk = (n) => Array.from({ length: n }, () =>
    CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('');
  const base = `${chunk(4)}-${chunk(4)}`;
  return prefix ? `${prefix.toUpperCase()}-${base}` : base;
}

async function handleAdminCreate(env, body) {
  const count = Math.max(1, Math.min(500, Number(body.count) || 1));
  const seats = Math.max(1, Math.min(10, Number(body.seats) || 2));
  const days = Math.max(1, Math.min(3650, Number(body.days) || 365));
  const prefix = String(body.prefix || '').trim();
  const created = [];
  for (let i = 0; i < count; i++) {
    let code = makeCode(prefix);
    // 极小概率撞码，重试几次
    for (let attempt = 0; attempt < 5; attempt++) {
      const exists = await readCode(env.DB, code);
      if (!exists) break;
      code = makeCode(prefix);
    }
    await env.DB.prepare('INSERT INTO codes (code, seats, expires_at, status, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(code, seats, now() + days * DAY, 'active', String(body.note || ''), now()).run();
    created.push(code);
  }
  return json({ ok: true, seats, days, codes: created });
}

async function handleAdminInspect(env, url) {
  const code = normalizeCode(url.searchParams.get('code'));
  if (!code) return fail(400, '缺少 code');
  const row = await readCode(env.DB, code);
  if (!row) return fail(404, '激活码不存在');
  const devices = await env.DB.prepare('SELECT device_id, activated_at, last_seen, build_tag, used_seconds FROM devices WHERE code = ? ORDER BY activated_at')
    .bind(code).all();
  return json({ ok: true, code: row, devices: (devices.results || []) });
}

async function handleAdminRevoke(env, body) {
  const code = normalizeCode(body.code);
  const result = await env.DB.prepare('UPDATE codes SET status = ? WHERE code = ?').bind('disabled', code).run();
  if (!result.success) return fail(500, '写入失败');
  return json({ ok: true, code, status: 'disabled' });
}

async function handleAdminUnbind(env, body) {
  const code = normalizeCode(body.code);
  const deviceId = String(body.deviceId || '').trim();
  if (!code || !deviceId) return fail(400, '缺少 code 或 deviceId');
  await env.DB.prepare('DELETE FROM devices WHERE code = ? AND device_id = ?').bind(code, deviceId).run();
  return json({ ok: true, code, deviceId, used: await seatCount(env.DB, code) });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();

    let body = {};
    if (method === 'POST') {
      try {
        body = await request.json();
      } catch {
        return fail(400, '请求体不是合法 JSON');
      }
    }

    try {
      if (path.startsWith('/admin')) {
        if (!equalConst(String(request.headers.get('X-Admin-Token') || ''), String(env.ADMIN_TOKEN || ''))) {
          return fail(401, '管理口令错误');
        }
        if (path === '/admin/codes' && method === 'POST') return await handleAdminCreate(env, body);
        if (path === '/admin/codes' && method === 'GET') return await handleAdminInspect(env, url);
        if (path === '/admin/revoke' && method === 'POST') return await handleAdminRevoke(env, body);
        if (path === '/admin/unbind' && method === 'POST') return await handleAdminUnbind(env, body);
        return fail(404, '未知管理接口');
      }

      if (method !== 'POST') return fail(405, '只接受 POST');
      if (path === '/activate') return await handleActivate(env, body);
      if (path === '/session') return await handleSession(env, body);
      if (path === '/heartbeat') return await handleHeartbeat(env, body);
      return fail(404, '未知接口');
    } catch (error) {
      return fail(500, '服务端异常', { detail: String(error && error.message || error) });
    }
  },
};
