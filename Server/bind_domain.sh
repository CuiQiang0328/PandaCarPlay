#!/usr/bin/env bash
# 用法：./bind_domain.sh api.example.com
# 前提：该域名已加入本 Cloudflare 账号（zone 状态 active，NS 已指向 Cloudflare）
set -euo pipefail
DOMAIN="${1:?用法: ./bind_domain.sh <域名>}"
cd "$(dirname "$0")"
if grep -q '^routes =' wrangler.toml; then
  echo "wrangler.toml 里已有 routes，先手工删掉旧行"
  exit 1
fi
printf '\nroutes = [{ pattern = "%s", custom_domain = true }]\n' "$DOMAIN" >> wrangler.toml
npx --yes wrangler@latest deploy
echo "绑定完成，测试： curl https://$DOMAIN/"
