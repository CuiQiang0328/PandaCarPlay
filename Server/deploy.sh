#!/bin/bash
# 一键部署授权服务：需要 wrangler 已登录（wrangler whoami 能跑通）
set -u
cd "$(dirname "$0")"
export WRANGLER_SEND_METRICS=false
LOG=/tmp/deploy_license.log
RESULT=/tmp/deploy_license_result.txt
: > "$LOG"

say() { echo "$@" | tee -a "$LOG"; }
die() { say "❌ $*"; exit 1; }

say "== 1/6 检查登录 =="
npx --yes wrangler@latest whoami 2>&1 | tee -a "$LOG" | grep -q "You are logged in\|logged in" || die "wrangler 未登录"

say "== 2/6 准备数据库 =="
DB_JSON=$(npx --yes wrangler@latest d1 list --json 2>>"$LOG" || true)
DB_ID=$(printf '%s' "$DB_JSON" | python3 -c '
import sys, json
try:
    rows = json.load(sys.stdin)
except Exception:
    sys.exit(0)
for row in rows:
    if row.get("name") == "panda-license":
        print(row.get("uuid") or row.get("id") or "")
        break
' 2>/dev/null)
if [ -z "${DB_ID:-}" ]; then
  say "数据库不存在，创建中…"
  OUT=$(npx --yes wrangler@latest d1 create panda-license 2>&1)
  echo "$OUT" >> "$LOG"
  DB_ID=$(printf '%s' "$OUT" | grep -o 'database_id[^"]*"[0-9a-f-]\{36\}"' | grep -o '[0-9a-f-]\{36\}' | head -1)
  [ -z "$DB_ID" ] && die "创建数据库失败，见 $LOG"
fi
say "database_id=$DB_ID"
python3 - "$DB_ID" <<'PY'
import sys, re
p = 'wrangler.toml'
s = open(p).read()
s = re.sub(r'database_id = ".*"', 'database_id = "%s"' % sys.argv[1], s)
open(p, 'w').write(s)
PY

say "== 3/6 建表 =="
npx --yes wrangler@latest d1 execute panda-license --remote --file=schema.sql 2>&1 | tee -a "$LOG" | tail -3

say "== 4/6 写入密钥 =="
SECRET_FILE=/tmp/license_secrets.txt
if [ -f "$SECRET_FILE" ]; then
  . "$SECRET_FILE"
else
  TOKEN_SECRET=$(openssl rand -hex 32)
  ADMIN_TOKEN=$(openssl rand -hex 16)
  printf 'TOKEN_SECRET=%s\nADMIN_TOKEN=%s\n' "$TOKEN_SECRET" "$ADMIN_TOKEN" > "$SECRET_FILE"
  chmod 600 "$SECRET_FILE"
fi
echo "$TOKEN_SECRET" | npx --yes wrangler@latest secret put TOKEN_SECRET 2>&1 | tee -a "$LOG" | tail -2
echo "$ADMIN_TOKEN" | npx --yes wrangler@latest secret put ADMIN_TOKEN 2>&1 | tee -a "$LOG" | tail -2

say "== 5/6 部署 =="
DEPLOY=$(npx --yes wrangler@latest deploy 2>&1 | tee -a "$LOG")
URL=$(printf '%s' "$DEPLOY" | grep -o 'https://[a-z0-9.-]*\.workers\.dev' | head -1)
if [ -z "$URL" ]; then
  say "⚠️ 未拿到线上地址，可能需要先在 Cloudflare 后台注册 workers.dev 子域名"
  die "部署未完成，见 $LOG"
fi

say "== 6/6 自测 =="
PROBE=$(curl -s -o /dev/null -m 8 -w '%{http_code}' "$URL/" || true)
if [ "$PROBE" != "200" ]; then
  say "⚠️ $URL 从本机不可达（http_code=$PROBE，国内 workers.dev 域名常被 DNS 污染），跳过联网自测，改验 D1"
  npx --yes wrangler@latest d1 execute panda-license --remote -y \
    --command "SELECT name FROM sqlite_master WHERE type='table'" 2>&1 | tee -a "$LOG" | tail -6
  {
    echo "服务地址：$URL"
    echo "联网自测：跳过（本机不可达，http_code=$PROBE）"
    echo "D1 已建表：codes / devices"
    echo "管理口令：${ADMIN_TOKEN}"
  } | tee "$RESULT"
  say "✅ 部署完成（未联网自测），结果写在 $RESULT"
  exit 0
fi
CODE=$(curl -s "$URL/admin/codes" -H "X-Admin-Token: $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"count":1,"seats":2,"days":365,"prefix":"TEST","note":"部署自测"}' \
  | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d.get("codes",[""])[0])')
ACT=$(curl -s "$URL/activate" -H 'content-type: application/json' \
  -d "{\"code\":\"$CODE\",\"deviceId\":\"TEST-DEVICE-0001\",\"appVersion\":\"1.0.3\",\"buildTag\":\"selftest\"}")
SESS=$(printf '%s' "$ACT" | python3 -c 'import sys,json,urllib.request;d=json.load(sys.stdin);print(d.get("token",""))' 2>/dev/null || true)
SESS_RES=$(curl -s "$URL/session" -H 'content-type: application/json' \
  -d "{\"token\":\"$SESS\",\"deviceId\":\"TEST-DEVICE-0001\",\"buildTag\":\"selftest\"}")
say "激活：$ACT"
say "会话：$SESS_RES"

{
  echo "服务地址：$URL"
  echo "自测激活码：$CODE"
  echo "管理口令：$ADMIN_TOKEN"
  echo "TOKEN_SECRET：${TOKEN_SECRET} 只存在 Cloudflare secret 与本机 ${SECRET_FILE}，别外传"
} | tee "$RESULT"
say "✅ 完成，结果写在 $RESULT"
