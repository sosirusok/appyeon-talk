import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';

const HOLD = 3000;
const SETTLE = 450;

interface Slot {
  id: string;
  /** 처리 시각. 미처리는 0 */
  gone: number;
}

/**
 * 연속 터치 방지를 위해 처리된 행을 약 3초간 유지.
 * 목록 재배치 직후 포인터 입력 무시.
 * 관찰 범위는 box의 직계 자식 요소.
 */
export function useStill(ids: string[]) {
  const box = useRef<HTMLDivElement>(null);
  const slots = useRef<Slot[]>([]);
  const tops = useRef(new Map<Element, number>());
  const moved = useRef(0);
  const [, draw] = useState(0);

  const t = Date.now();
  const was = slots.current.map((s) => ({ id: s.id, gone: ids.includes(s.id) ? 0 : s.gone || t }));
  const rest = HOLD - (t - Math.max(0, ...was.map((s) => s.gone)));
  const list: Slot[] = ids.map((id) => ({ id, gone: 0 }));
  if (rest > 0)
    was.forEach((s, i) => {
      if (!s.gone) return;
      const prev = was
        .slice(0, i)
        .reverse()
        .find((p) => list.some((x) => x.id === p.id));
      list.splice(prev ? list.findIndex((x) => x.id === prev.id) + 1 : 0, 0, s);
    });

  const measure = () => {
    const now = new Map([...(box.current?.children ?? [])].map((c) => [c, (c as HTMLElement).offsetTop]));
    for (const [c, y] of tops.current) if (now.has(c) && now.get(c) !== y) moved.current = performance.now();
    tops.current = now;
  };
  useLayoutEffect(() => {
    slots.current = list;
    measure();
  });
  useEffect(() => {
    const o = new ResizeObserver(measure);
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  const held = list.some((s) => s.gone);
  useEffect(() => {
    if (!held) return;
    const id = setTimeout(() => draw((n) => n + 1), rest + 20);
    return () => clearTimeout(id);
  });

  const onClickCapture = (e: MouseEvent) => {
    // 키보드 입력은 위치 검사 제외
    if (e.detail && performance.now() - moved.current < SETTLE) {
      e.stopPropagation();
      e.preventDefault();
    }
  };
  return { list, on: { ref: box, onClickCapture } };
}
