#!/usr/bin/env bash
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo 'sudo appyeon-backup'; exit 1; }
cd /
umask 077
# 새 백업 검증 후 교체
tmp=$(mktemp /var/tmp/appyeon-backup.XXXXXXXX)
trap 'rm -f -- "$tmp"' EXIT
runuser -u postgres -- pg_dump --format=custom --no-owner --no-acl appyeon > "$tmp"
pg_restore --list "$tmp" >/dev/null
runuser -u ubuntu -- bash -ec '
    umask 077
    out=$(mktemp /home/ubuntu/.appyeon.XXXXXXXX)
    cat > "$out"
    mv -fT -- "$out" /home/ubuntu/appyeon-backup.dump
' < "$tmp"
echo '백업 저장 완료  /home/ubuntu/appyeon-backup.dump'
