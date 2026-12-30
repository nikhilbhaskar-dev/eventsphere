#!/usr/bin/env bash
# Saves one secret, encrypted, in AWS Parameter Store. Your typing is not shown and
# the value never appears in your shell history.
#   infra/set-secret.sh DATABASE_URL
#   openssl rand -base64 48 | infra/set-secret.sh TICKET_SIGNING_SECRET
set -euo pipefail
name=${1:?Usage: infra/set-secret.sh NAME}
if [ -t 0 ]; then
  read -rsp "Paste $name, then press Enter: " value
  echo
else
  value=$(cat)
fi
[ -n "$value" ] || { echo "Nothing was entered"; exit 1; }
# Through a pipe, so the value never shows in the list of running programs.
printf '%s' "$value" | aws ssm put-parameter --region ap-southeast-1 --name "/eventsphere/prod/$name" \
  --type SecureString --overwrite --value file:///dev/stdin >/dev/null
echo "Saved $name"
