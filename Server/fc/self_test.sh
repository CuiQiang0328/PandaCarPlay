#!/usr/bin/env bash
# 用法：./self_test.sh https://xxx.fcapp.run <ADMIN_TOKEN>
set -euo pipefail
U="${1:?用法: ./self_test.sh <函数地址> <ADMIN_TOKEN>}"
A="${2:?需要 ADMIN_TOKEN}"
J='content-type: application/json'
echo "== /ping"; curl -s -m 20 "$U/ping"; echo
echo "== 生成激活码"
R=$(curl -s -m 20 -X POST "$U/admin/codes" -H "X-Admin-Token: $A" -H "$J" \
  -d '{"count":1,"seats":2,"days":365,"prefix":"TEST","note":"部署自测"}')
echo "$R"
C=$(printf '%s' "$R" | python3 -c 'import sys,json;d=json.load(sys.stdin);print(d["codes"][0])')
echo "== 激活 $C"
ACT=$(curl -s -m 20 -X POST "$U/activate" -H "$J" -d "{\"code\":\"$C\",\"deviceId\":\"TEST-DEVICE-0001\",\"appVersion\":\"1.0.3\",\"buildTag\":\"selftest\"}")
echo "$ACT"
T=$(printf '%s' "$ACT" | python3 -c 'import sys,json;print(json.load(sys.stdin)["token"])')
echo "== 会话"
curl -s -m 20 -X POST "$U/session" -H "$J" -d "{\"token\":\"$T\",\"deviceId\":\"TEST-DEVICE-0001\",\"buildTag\":\"selftest\"}"; echo
echo "== 心跳"
curl -s -m 20 -X POST "$U/heartbeat" -H "$J" -d "{\"token\":\"$T\",\"deviceId\":\"TEST-DEVICE-0001\",\"usageSeconds\":60}"; echo
echo "== 查询绑定"
curl -s -m 20 "$U/admin/codes?code=$C" -H "X-Admin-Token: $A"; echo
echo "== 吊销后会话（应为 403）"
curl -s -m 20 -X POST "$U/admin/revoke" -H "X-Admin-Token: $A" -H "$J" -d "{\"code\":\"$C\"}" > /dev/null
curl -s -m 20 -X POST "$U/session" -H "$J" -d "{\"token\":\"$T\",\"deviceId\":\"TEST-DEVICE-0001\",\"buildTag\":\"selftest\"}"; echo
echo "== 完"
printf '%s\n' "$U" > /tmp/fc_endpoint.txt
printf 'CODE=%s\nADMIN_TOKEN=%s\n' "$C" "$A" >> /tmp/fc_endpoint.txt
