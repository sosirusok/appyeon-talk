import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

// 공유 이미지의 절대 주소
const site = process.env.SITE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '');
const share: Plugin = { name: 'share', transformIndexHtml: (html) => html.replaceAll('%SITE%', site.replace(/\/+$/, '')) };

// 홈 화면 바로가기와 직원 페이지의 매니페스트 분리
const copies: Plugin = {
  name: 'copies',
  apply: 'build',
  enforce: 'post',
  generateBundle(_, bundle) {
    const page = bundle['index.html'];
    if (page?.type !== 'asset') return this.error('index.html 누락');
    const html = String(page.source);
    for (const k of ['home', 'admin']) {
      const source = html.replace('/manifest.webmanifest', `/${k}.webmanifest`).replace(/(apple-mobile-web-app-title" content=")[^"]*/, k === 'admin' ? '$1압편 관리' : '$1테이블톡');
      if (!source.includes(`/${k}.webmanifest`)) this.error('매니페스트 경로 설정 실패');
      this.emitFile({ type: 'asset', fileName: `${k}.html`, source });
    }
  },
};

export default defineConfig({
  plugins: [react(), share, copies],
  build: { target: ['es2022', 'safari16', 'chrome107'], assetsInlineLimit: 2048, chunkSizeWarningLimit: 700 },
});
