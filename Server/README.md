# 熊猫车机互联 · 授权服务（Cloudflare Worker + D1）

三个客户端接口 + 四个管理接口，单文件 Worker，无需自建服务器，免费额度日常够用。

## 一、先把服务跑起来（大约 10 分钟）

```bash
# 0. 准备：Cloudflare 账号（免费）、Node 18+
npm i -g wrangler
wrangler login                      # 浏览器登录授权

cd Server

# 1. 建数据库，输出里有一行 database_id，复制到 wrangler.toml
wrangler d1 create panda-license

# 2. 建表
wrangler d1 execute panda-license --remote --file=schema.sql

# 3. 两个密钥（TOKEN_SECRET 换成你自己的随机串，别写进代码）
openssl rand -hex 32                                  # 记下这个值
wrangler secret put TOKEN_SECRET                      # 粘贴上一步的串
wrangler secret put ADMIN_TOKEN                       # 管理口令，随便定，但要长

# 4. 部署
wrangler deploy
# 成功后你会得到一个地址，形如 https://panda-license.xxx.workers.dev
```

本地调试试跑（不动线上库）：`wrangler dev`，会自动带一个本地 D1。

## 二、接口怎么用

管理接口固定带请求头 `X-Admin-Token: <你的 ADMIN_TOKEN>`。

### 生成激活码

```bash
curl -s https://panda-license.xxx.workers.dev/admin/codes \
  -H "X-Admin-Token: $ADMIN" -H "content-type: application/json" \
  -d '{"count":10,"seats":2,"days":365,"prefix":"PY","note":"第一批"}'
# → {"ok":true,"seats":2,"days":365,"codes":["PY-XXXX-XXXX", ...]}
```

`seats` 是这台手机能绑几台设备，`days` 是有效期天。

### 查码 / 吊销 / 解绑

```bash
curl -s ".../admin/codes?code=PY-XXXX-XXXX" -H "X-Admin-Token: $ADMIN"   # 看绑了哪几台
curl -s .../admin/revoke  -H "X-Admin-Token: $ADMIN" -d '{"code":"PY-XXXX-XXXX"}'
curl -s .../admin/unbind  -H "X-Admin-Token: $ADMIN" -d '{"code":"PY-XXXX-XXXX","deviceId":"..."}'
```

### 客户端三个接口

```bash
# 激活：拿长期票据（存 Keychain）
POST /activate  {"code":"PY-XXXX-XXXX","deviceId":"...","appVersion":"1.0.3","buildTag":"..."}
# → {"ok":true,"token":"...","seats":2,"used":1,"offlineUntil":...}

# 起流前：换 30 分钟有效的会话密钥（这里就会检查吊销/席位/版本黑名单）
POST /session   {"token":"...","deviceId":"...","buildTag":"..."}
# → {"ok":true,"sessionKey":"...","nonce":"...","ttl":1800}

# 使用中：心跳，顺便被告知是否已被吊销
POST /heartbeat {"token":"...","deviceId":"...","usageSeconds":600}
```

失败一律返回 `{"ok":false,"error":"中文原因"}`，客户端直接读 `error` 弹给用户。

## 三、拉黑某个版本

```bash
wrangler secret put DENY_BUILDS     # 值形如 1.0.3-30,CW-ABCD1234
```

客户端传的 `buildTag` 可以是你打包时算出的**代码段摘要**（`CWTextDigest`），也可以是版本号。命中就直接 403，
这样“改过包的二进制”连会话密钥都换不到——判断发生在服务端，客户端打补丁也没用。

## 四、安全注意

- `TOKEN_SECRET` 只存在 Worker secret 里，不要提交进 Git、不要打进 App
- 票据是无状态 HMAC，不写库，靠 `payload.exp`（30 天）和 `ofu`（24 小时离线宽限）控制
- 想临时全站停服：把所有码置 `disabled`，或直接 `wrangler deployments` 回滚
- 高频刷接口目前没限速，用户量上来再加 Cloudflare Rate Limiting 规则（免费版有基础限流）

## 五、客户端还需要接什么

1. 激活页：输入码 → 调 `/activate` → token 存 **Keychain**（`kSecAttrAccessibleAfterFirstUnlock`）
2. 启动 CarPlay 前调 `/session`，失败就拒绝启动；成功才进入起流流程
3. 每 10 分钟 `/heartbeat`，403 且 `revoked=true` 时立即 `stop()`
4. 断网：`offlineUntil` 之前允许启动，之后必须联网刷新
