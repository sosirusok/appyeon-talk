import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { createApp } from './app.js';
import { boot } from './db.js';
import { env, missing } from './env.js';
import { sweep } from './jobs.js';

/** 개발 서버 및 단일 호스트 운영 서버 */
const port = Number(process.env.PORT) || 5173;
const prod = env.localCaddy || process.argv.includes('--preview') || process.env.NODE_ENV === 'production';
const app = createApp();
const api = app.listeners('request')[0] as (req: unknown, res: unknown) => void;
app.removeAllListeners('request');

if (env.localCaddy) {
  const need = missing();
  if (need.length) throw new Error(`필수 설정 누락: ${need.join(', ')}`);
  if (!env.site.startsWith('https://') || new URL(env.site).origin !== env.site) throw new Error('SITE_URL에 공개 HTTPS 주소가 필요합니다.');
  await boot();
  await sweep(true);
  // 접속자가 없는 시간에도 영업일 변경과 만료 항목 처리
  const maintain = async () => {
    try {
      await sweep();
    } catch {
      console.error('정기 정리 실패');
    }
    setTimeout(maintain, 60_000).unref();
  };
  setTimeout(maintain, 60_000).unref();
}

if (prod) {
  const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
    '.webmanifest': 'application/manifest+json',
    '.txt': 'text/plain; charset=utf-8',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
  };
  // 배포 환경의 응답 헤더 적용
  const conf = JSON.parse(await readFile('vercel.json', 'utf8')) as {
    headers: { source: string; headers: { key: string; value: string }[] }[];
  };
  const rules = conf.headers.map((h) => ({ at: new RegExp(`^${h.source}$`), headers: h.headers }));
  app.on('request', (req, res) => {
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      if (!path.startsWith('/') || path.includes('\0')) throw new Error();
    } catch {
      res.writeHead(400).end();
      return;
    }
    for (const r of rules) if (r.at.test(path)) for (const h of r.headers) res.setHeader(h.key, h.value);
    if (path.startsWith('/api/')) return api(req, res);
    const file = join('dist', normalize(path).replace(/^(\.\.[/\\])+/, ''));
    const send = (f: string) =>
      readFile(f).then((b) => {
        res.writeHead(200, { 'content-type': types[extname(f)] ?? 'application/octet-stream' });
        res.end(b);
      });
    const page = path === '/home' ? 'dist/home.html' : /^\/admin(\/|$)/.test(path) ? 'dist/admin.html' : 'dist/index.html';
    (extname(file) ? send(file) : Promise.reject(new Error())).catch(() => send(page)).catch(() => res.writeHead(404).end());
  });
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ configLoader: 'native', server: { middlewareMode: true, hmr: { server: app } }, appType: 'spa' });
  app.on('request', (req, res) => ((req.url ?? '').startsWith('/api/') ? api(req, res) : vite.middlewares(req, res)));
}
const host = env.localCaddy ? '127.0.0.1' : undefined;
app.listen({ port, host }, () => console.log(`http://${host ?? 'localhost'}:${port}`));
