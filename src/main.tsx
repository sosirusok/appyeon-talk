import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { Guest } from './guest/App';
import { reopen } from './lib/again';
import './styles/base.css';
import './styles/guest.css';
import { Opening, Safe } from './ui/Safe';

// 모듈 로드 실패 시 새로고침
const Admin = lazy(() => import('./admin/App').catch((e: unknown) => (reopen(4) ? new Promise<never>(() => {}) : Promise.reject(e))));

// 가상 키보드에 따른 뷰포트 높이 보정
const vv = window.visualViewport;
if (vv) {
  const root = document.documentElement;
  let tall = 0;
  let wide = 0;
  const fit = () => {
    if (vv.scale > 1.05) return;
    // 가상 키보드와 화면 회전 구분 시 너비 변화 기준 적용
    if (window.innerWidth !== wide) {
      wide = window.innerWidth;
      tall = 0;
    }
    tall = Math.max(tall, window.innerHeight, vv.height);
    root.style.setProperty('--vh', `${Math.round(vv.height)}px`);
    root.style.setProperty('--vt', `${Math.round(vv.offsetTop)}px`);
    const typing = document.activeElement?.matches('input:not([type=file]),textarea');
    root.toggleAttribute('data-kb', !!typing && matchMedia('(pointer: coarse)').matches && tall - vv.height > 140);
  };
  vv.addEventListener('resize', fit);
  vv.addEventListener('scroll', fit);
  addEventListener('focusin', () => setTimeout(fit, 60));
  addEventListener('focusout', () => setTimeout(fit, 60));
  fit();
}

createRoot(document.getElementById('root')!).render(
  <Safe>
    {location.pathname.startsWith('/admin') ? (
      <Suspense fallback={<Opening />}>
        <Admin />
      </Suspense>
    ) : (
      <Guest />
    )}
  </Safe>,
);
