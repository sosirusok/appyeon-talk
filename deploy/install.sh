#!/usr/bin/env bash
# 전용 Oracle Cloud Ubuntu 24.04 서버
set -Eeuo pipefail
umask 022
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export DEBIAN_FRONTEND=noninteractive
say() { printf '\n%s\n' "$*"; }
die() { printf '\n%s\n' "$*" >&2; exit 1; }
trap 'printf "\n설치 실패 (install.sh %s행). 위 오류를 확인하세요.\n" "$LINENO" >&2' ERR
domain=${1:-}
[[ $domain =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.duckdns\.org$ ]] || die '주소 형식은 example.duckdns.org 입니다. https://와 경로는 제외합니다.'
[[ $EUID -eq 0 ]] || die "sudo bash deploy/install.sh $domain"
source /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 ]] || die 'Ubuntu 24.04 전용 설치 파일입니다.'
case "$(uname -m)" in
  aarch64) cpu=arm64;;
  x86_64) cpu=x64;;
  *) die '지원하지 않는 CPU입니다.';;
esac
getent passwd ubuntu >/dev/null || die 'ubuntu 사용자 계정이 없습니다.'
exec 9>/run/lock/appyeon-install.lock
flock -n 9 || die '이미 설치 중입니다.'
src=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
cd /
for item in package.json package-lock.json tsconfig.json index.html vercel.json vite.config.ts server/dev.ts shared/games.ts src/main.tsx src/admin/outline.ts public/art/hello.webp deploy/Caddyfile.in deploy/appyeon.service deploy/backup.sh; do
  [[ -f "$src/$item" ]] || die "파일 누락 $item. GitHub 업로드 목록을 확인하세요."
done
[[ -z "$(find "$src" -type l -print -quit)" ]] || die '심볼릭 링크가 없는 소스 ZIP이 필요합니다.'
base=/opt/appyeon
etc=/etc/appyeon
cfg=$etc/app.env
if [[ ! -f "$etc/managed" ]]; then
  for item in "$base" "$etc" /etc/caddy/Caddyfile /etc/systemd/system/appyeon.service /usr/local/sbin/appyeon-backup; do
    [[ ! -e "$item" ]] || die "기존 설정을 보호하기 위해 설치를 중단합니다. $item"
  done
  for acct in appyeon appyeon-build; do
    if id "$acct" >/dev/null 2>&1; then die "기존 계정이 있습니다. $acct"; fi
  done
  if [[ -d /etc/postgresql ]]; then die '기존 PostgreSQL 서버가 있습니다. 새 Ubuntu 인스턴스를 사용하세요.'; fi
  install -d -m 0755 "$base"
  install -d -m 0700 "$etc"
  touch "$etc/managed"
fi
if [[ -f "$cfg" ]] && ! grep -Fxq "SITE_URL=https://$domain" "$cfg"; then
  die '기존 서비스와 도메인이 다릅니다. QR 주소 보호를 위해 설치를 중단합니다.'
fi
# 인스턴스 메타데이터의 공인 IP와 DNS가 일치하는지 먼저 확인한다.
say '[1/7] 도메인 및 서버 확인'
python3 - "$domain" <<'PY'
import ipaddress,json,socket,sys,urllib.request
host=sys.argv[1]
try:
    req=urllib.request.Request("http://169.254.169.254/opc/v2/vnics/",headers={"Authorization":"Bearer Oracle"})
    reader=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with reader.open(req,timeout=4) as f:
        pub={v.get("publicIp") for v in json.load(f) if v.get("publicIp")}
except Exception:
    pub=set()
try:
    data=socket.getaddrinfo(host,443,type=socket.SOCK_STREAM)
except OSError:
    sys.exit("DNS 조회 실패. DuckDNS 주소와 IP를 확인한 다음 잠시 후 다시 실행하세요.")
v4={a[-1][0] for a in data if a[0]==socket.AF_INET}
v6={a[-1][0] for a in data if a[0]==socket.AF_INET6}
if len(v4)!=1 or not all(ipaddress.ip_address(a).is_global for a in v4) or v6 or (pub and not v4<=pub):
    sys.exit("DuckDNS에 서버의 공인 IPv4 하나만 입력하세요. IPv6 입력란은 비워 둡니다.")
print(host,"→",next(iter(v4)))
PY
if [[ ! -s "$cfg" && ${2:-} != --generate-staff ]]; then
  [[ -t 0 ]] || die 'SSH 터미널에서 직접 실행하세요.'
  say '직원 로그인 비밀번호를 정하세요. 영문, 숫자, - 또는 _ 로 16~64자. 입력 문자는 화면에 표시되지 않습니다.'
  while :; do
    read -r -s -p '새 비밀번호  ' pw; printf '\n'
    [[ $pw =~ ^[a-zA-Z0-9_-]{16,64}$ ]] || { echo '길이 또는 문자 형식을 확인하세요.'; continue; }
    read -r -s -p '한 번 더 입력  ' again; printf '\n'
    [[ $again == "$pw" ]] && break
    echo '두 입력이 일치하지 않습니다.'
  done
  unset again
fi
say '[2/7] Ubuntu 패키지 및 PostgreSQL 설치'
if command -v cloud-init >/dev/null; then cloud-init status --wait || [[ $? -eq 2 ]]; fi
apt-get -o Acquire::Retries=3 update
apt-get -o DPkg::Lock::Timeout=180 --no-install-recommends install -y curl ca-certificates openssl xz-utils postgresql postgresql-client caddy iptables iptables-persistent
systemctl enable --now postgresql
for n in {1..30}; do pg_isready -q -h 127.0.0.1 && break; sleep 1; done
pg_isready -q -h 127.0.0.1 || die '로컬 PostgreSQL이 준비되지 않았습니다.'
if [[ ! -s "$cfg" ]]; then
  if [[ ${2:-} == --generate-staff ]]; then
    pw=$(openssl rand -hex 16)
    echo '초기 직원 비밀번호는 서버 전용 설정에만 저장합니다.'
  fi
  dbpw=$(openssl rand -hex 32)
  cron=$(openssl rand -hex 32)
  (
    umask 077
    printf 'SITE_URL=https://%s\nADMIN_PASSWORD=%s\nDATABASE_URL=postgresql://appyeon:%s@127.0.0.1:5432/appyeon\nCRON_SECRET=%s\n' "$domain" "$pw" "$dbpw" "$cron" > "$etc/app.env.new"
    mv "$etc/app.env.new" "$cfg"
  )
  unset pw cron dbpw
fi
dbpw=$(sed -n 's|^DATABASE_URL=postgresql://appyeon:\([0-9a-f]*\)@127.0.0.1:5432/appyeon$|\1|p' "$cfg")
[[ $dbpw =~ ^[0-9a-f]{64}$ ]] || die '데이터베이스 설정 형식을 확인하세요.'
psql_local() { runuser -u postgres -- psql -X -q -v ON_ERROR_STOP=1 -d postgres "$@"; }
if [[ $(psql_local -Atc "SELECT count(*) FROM pg_roles WHERE rolname='appyeon'") == 0 ]]; then
  psql_local <<SQL
CREATE ROLE appyeon LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '$dbpw';
SQL
fi
if [[ $(psql_local -Atc "SELECT count(*) FROM pg_database WHERE datname='appyeon'") == 0 ]]; then
  runuser -u postgres -- createdb --owner=appyeon appyeon
fi
PGPASSWORD="$dbpw" psql -h 127.0.0.1 -U appyeon -X -d appyeon -Atqc 'SELECT 1' >/dev/null
unset dbpw
for acct in appyeon appyeon-build; do
  if ! id "$acct" >/dev/null 2>&1; then useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$acct"; fi
done
say '[3/7] Node.js 24 설치'
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
cd "$tmp"
url=https://nodejs.org/dist/latest-v24.x
download() { curl -fSsL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 "$1" -o "$2"; }
download "$url/SHASUMS256.txt" sums
archive=$(awk -v cpu="$cpu" '$2 ~ ("^node-v24[.][0-9]+[.][0-9]+-linux-" cpu "[.]tar[.]xz$"){print $2}' sums)
[[ $archive =~ ^node-v24\.[0-9]+\.[0-9]+-linux-(arm64|x64)\.tar\.xz$ ]] || die 'Node.js 배포 파일 확인 실패'
node_dir="$base/${archive%.tar.xz}"
if [[ ! -x "$node_dir/bin/node" ]]; then
  download "$url/$archive" "$archive"
  awk -v a="$archive" '$2 == a' sums | sha256sum -c -
  unpacked=$(mktemp -d "$base/.node.XXXXXXXX")
  chmod 755 "$unpacked"
  tar -xJf "$archive" --no-same-owner --strip-components=1 -C "$unpacked"
  mv -T "$unpacked" "$node_dir"
fi
cd /
say '[4/7] 테이블톡 빌드'
install -d -m 0755 "$base/releases"
release=$(mktemp -d "$base/releases/build.XXXXXXXX")
chmod 755 "$release"
for part in src server shared public api tests index.html package.json package-lock.json tsconfig.json vite.config.ts vitest.config.ts vercel.json; do
  cp -R -- "$src/$part" "$release/"
done
chown -R appyeon-build:appyeon-build "$release"
builder() {
  runuser -u appyeon-build -- env -i HOME="$release/.build" PATH="$node_dir/bin:/usr/bin:/bin" SITE_URL="https://$domain" "$@"
}
cd "$release"
builder npm ci --include=dev --no-audit --no-fund
builder npm run typecheck
builder npm run build
test -s dist/index.html
test -s dist/admin.html
cd /
[[ "$release" == "$base/releases/build."* ]] || die '빌드 경로 확인 실패'
rm -rf -- "$release/.build"
chown -R root:root "$release"
chmod -R u+rwX,go+rX,go-w "$release"
install -m 755 "$src/deploy/backup.sh" /usr/local/sbin/appyeon-backup
if [[ -L "$base/current" ]]; then
  umask 077
  install -d -m 700 /var/backups/appyeon
  runuser -u postgres -- pg_dump -Fc appyeon > /var/backups/appyeon/before-update.dump.tmp
  pg_restore --list /var/backups/appyeon/before-update.dump.tmp >/dev/null
  mv /var/backups/appyeon/before-update.dump{.tmp,}
  umask 022
fi
say '[5/7] 서비스 등록 및 데이터베이스 확인'
sed "s/@DOMAIN@/$domain/g" "$src/deploy/Caddyfile.in" > "$tmp/Caddyfile"
caddy validate --config "$tmp/Caddyfile" --adapter caddyfile
old=$(readlink "$base/current" || true)
oldnode=$(readlink "$base/node" || true)
replace_link() {
  ln -sfn "$1" "$2.link"
  mv -Tf "$2.link" "$2"
}
install -m 0644 "$src/deploy/appyeon.service" /etc/systemd/system/appyeon.service
replace_link "$node_dir" "$base/node"
replace_link "$release" "$base/current"
systemctl daemon-reload
systemctl enable appyeon
systemctl restart appyeon
healthy() {
  curl -fsS --connect-timeout 2 --max-time 4 "$@" 2>/dev/null | grep -Fq '"ok":true'
}
for n in {1..35}; do healthy http://127.0.0.1:5173/api/health && break; sleep 1; done
if ! healthy http://127.0.0.1:5173/api/health; then
  if [[ -n "$old" && -n "$oldnode" ]]; then
    replace_link "$old" "$base/current"
    replace_link "$oldnode" "$base/node"
    systemctl restart appyeon
  fi
  die '서버 시작 실패. sudo journalctl -u appyeon -n 30 --no-pager 로 확인하세요.'
fi
say '[6/7] 웹 포트와 HTTPS 구성'
rules=/etc/iptables/rules.v4
install -d -m 0755 /etc/iptables
if [[ -s "$rules" && ! -e "$etc/original.rules.v4" ]]; then install -m 0600 "$rules" "$etc/original.rules.v4"; fi
web=(-p tcp -m multiport --dports 80,443 -j ACCEPT)
iptables -w 10 -C INPUT "${web[@]}" 2>/dev/null || iptables -w 10 -I INPUT 1 "${web[@]}"
iptables-save > "$tmp/rules.v4"
iptables-restore --test < "$tmp/rules.v4"
install -m 0600 "$tmp/rules.v4" "$rules"
systemctl enable netfilter-persistent
if [[ ! -f "$etc/initial.Caddyfile" && -f /etc/caddy/Caddyfile ]]; then
  install -m 0600 /etc/caddy/Caddyfile "$etc/initial.Caddyfile"
fi
install -m 0644 "$tmp/Caddyfile" /etc/caddy/Caddyfile
systemctl enable caddy
systemctl restart caddy
say '[7/7] 인증서 및 HTTPS 응답 점검'
echo "상태 확인  https://$domain/api/health"
echo "직원 로그인  https://$domain/admin"
for n in {1..24}; do
  if healthy --resolve "$domain:443:127.0.0.1" "https://$domain/api/health"; then
    say '서버 내부 HTTPS 검사 통과. 휴대폰 데이터로 위 주소를 확인하세요.'
    exit 0
  fi
  sleep 5
done
die '앱은 실행 중이며 HTTPS 확인이 필요합니다. 공인 IP, DNS 및 OCI 80·443 규칙을 확인한 후 sudo journalctl -u caddy -n 30 --no-pager 로 인증서 상태를 확인하세요.'
