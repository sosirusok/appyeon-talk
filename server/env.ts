const e = process.env;

/** DB 연결 주소의 허용 옵션만 유지 */
function tidy(raw: string): string {
  if (!raw) return '';
  const u = new URL(raw);
  const keep = new Set(['sslmode', 'channel_binding', 'sslrootcert', 'sslnegotiation']);
  for (const k of [...u.searchParams.keys()]) if (!keep.has(k)) u.searchParams.delete(k);
  const local = ['localhost', '127.0.0.1', '[::1]', ''].includes(u.hostname);
  if (!local && !u.searchParams.has('sslmode')) u.searchParams.set('sslmode', 'require');
  return u.toString();
}

const pooled = e.DATABASE_URL || e.POSTGRES_URL || e.POSTGRES_PRISMA_URL || '';
const direct = e.DATABASE_URL_UNPOOLED || e.POSTGRES_URL_NON_POOLING || e.DIRECT_URL || pooled.replace('-pooler.', '.');

export const env = {
  db: tidy(pooled),
  dbDirect: tidy(direct),
  adminPassword: e.ADMIN_PASSWORD || '',
  cronSecret: e.CRON_SECRET || '',
  region: e.VERCEL_REGION || 'local',
  vercel: !!e.VERCEL,
  localCaddy: e.TRUST_LOCAL_CADDY === '1',
  /** 인쇄용 QR의 고정 주소 */
  site: (e.SITE_URL || (e.VERCEL_ENV === 'production' && e.VERCEL_PROJECT_PRODUCTION_URL ? `https://${e.VERCEL_PROJECT_PRODUCTION_URL}` : '')).replace(/\/+$/, ''),
  /** 함수 실행 제한보다 짧은 연결 유지 시간(초) */
  wsLife: Math.max(20, Number(e.WS_LIFE) || 280),
};

export const missing = () => [...(env.db ? [] : ['DATABASE_URL']), ...(env.adminPassword ? [] : ['ADMIN_PASSWORD'])];
