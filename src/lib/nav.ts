import { useEffect, useRef, type RefObject } from 'react';

/**
 * 대화방, 시트 및 확인 창의 레이어 관리.
 * 뒤로 가기 및 Esc는 최상단 한 개에만 적용.
 * 하위 레이어는 비활성화 후 닫을 때 포커스 복원.
 */
interface Layer {
  box: HTMLElement;
  /** 생략 시 선택 필수 */
  close?: () => void;
}
const layers: Layer[] = [];

// 닫을 수 있는 레이어 수와 방문 기록 깊이 동기화

const stack: Layer[] = [];
let depth = 0;
let queued = false;
let busy = false;

function settle() {
  queued = false;
  if (busy) return;
  while (depth < stack.length) history.pushState({ d: ++depth }, '');
  if (depth > stack.length) {
    const back = depth - stack.length;
    depth = stack.length;
    busy = true;
    history.go(-back);
  }
}
const queue = () => {
  if (queued) return;
  queued = true;
  queueMicrotask(settle);
};
const depthOf = (state: unknown) => (state as { d?: number } | null)?.d ?? 0;

addEventListener('popstate', (e) => {
  if (busy) {
    busy = false;
    queue();
    return;
  }
  depth = depthOf(e.state);
  while (stack.length > depth) stack.pop()!.close!();
  // 앞으로 가기로 복원된 빈 기록 제거
  if (depth > stack.length) queue();
});
// 새로고침 후 이전 레이어 기록 정리
depth = depthOf(history.state);
if (depth) queue();

// 배경 비활성화

const height = (el: HTMLElement) => (el.closest('.veil.mid') ? 2 : el.closest('.veil') ? 1 : 0);
/** 화면상 최상위 레이어 */
const top = () =>
  [...layers].sort((a, b) => height(a.box) - height(b.box) || (a.box.compareDocumentPosition(b.box) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)).at(-1);

function cover() {
  for (const el of document.querySelectorAll<HTMLElement>('[data-under]')) {
    el.inert = false;
    delete el.dataset.under;
  }
  const root = document.getElementById('root');
  for (let el = top()?.box; el?.parentElement && el !== root; el = el.parentElement) {
    for (const near of el.parentElement.children) {
      if (near === el || !(near instanceof HTMLElement) || near.matches('.toasts, .popup')) continue;
      near.inert = true;
      near.dataset.under = '';
    }
  }
}

addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.isComposing) return;
  const t = top();
  if (t && t === stack.at(-1)) t.close!();
});

/** close 생략 시 뒤로 가기 차단 */
export function useLayer(box: RefObject<HTMLElement | null>, close?: () => void) {
  const ref = useRef(close);
  ref.current = close;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const last = document.activeElement as HTMLElement | null;
    const me: Layer = { box: el, close: ref.current && (() => ref.current!()) };
    layers.push(me);
    if (me.close) stack.push(me);
    cover();
    queue();
    (el.querySelector<HTMLElement>('[data-first]') ?? el).focus({ preventScroll: true });
    return () => {
      layers.splice(layers.indexOf(me), 1);
      const i = stack.indexOf(me);
      if (i >= 0) stack.splice(i, 1);
      cover();
      queue();
      if (last?.isConnected) last.focus({ preventScroll: true });
    };
  }, [box]);
}
