import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { Msg, Who } from '../../shared/types';
import { clock } from '../lib/util';
import { Burst, Plate } from './brand';
import { Icon } from './icons';

export type Line = Msg & { state?: string };

/** 연속 메시지 그룹 계산 */
export type Item =
  | { t: 'msg'; m: Line; head: boolean; tail: boolean }
  /** big은 최신 건배 효과. 후속 메시지 도착 시 축소. */
  | { t: 'cheers'; list: Line[]; big: boolean }
  | { t: 'note'; m: Line };

const GAP = 3 * 60_000;
const author = (m: Line) => m.who?.id ?? (m.k === 'staff' ? `staff:${m.staff}` : '');

export function arrange(list: Line[]): Item[] {
  const out: Item[] = [];
  for (const [i, m] of list.entries()) {
    if (m.k === 'enter' || m.k === 'info') {
      out.push({ t: 'note', m });
      continue;
    }
    if (m.k === 'cheers' && !m.del) {
      const last = out.at(-1);
      // 연속 건배 묶음
      if (last?.t === 'cheers') last.list.push(m);
      else out.push({ t: 'cheers', list: [m], big: false });
      continue;
    }
    const near = (o?: Line) =>
      !!o &&
      (o.k !== 'cheers' || !!o.del) &&
      o.k !== 'enter' &&
      o.k !== 'info' &&
      author(o) === author(m) &&
      Math.abs(o.at - m.at) < GAP;
    out.push({ t: 'msg', m, head: !near(list[i - 1]), tail: !near(list[i + 1]) });
  }
  const last = out.at(-1);
  if (last?.t === 'cheers') last.big = true;
  return out;
}

const URLISH = /(https?:\/\/[^\s]+)/g;
/** URL만 링크로 변환 */
function rich(b: string): ReactNode {
  if (!b.includes('http')) return b;
  return b.split(URLISH).map((x, i) =>
    /^https?:\/\//.test(x) ? (
      <a key={i} href={x} target="_blank" rel="noopener noreferrer nofollow">
        {x}
      </a>
    ) : (
      x
    ),
  );
}

export interface BubbleProps {
  m: Line;
  head: boolean;
  tail: boolean;
  mine: boolean;
  /** 발신자 표시 여부. 1:1 대화 제외. */
  named: boolean;
  /** 아직 안 읽은 사람 수 */
  left?: number;
  /** 새 메시지 진입 효과 */
  pop?: boolean;
  /** 기존 메시지에도 최신 좌석 및 프로필 반영 */
  Av: ComponentType<{ who: Who }>;
  Name: ComponentType<{ m: Line }>;
  who?: (id: string) => void;
  hold?: (m: Line) => void;
  /** 단일 터치로 메뉴 열기 */
  tap?: boolean;
  jump?: (id: number) => void;
  redo?: (m: Line) => void;
  drop?: (m: Line) => void;
}

export const Bubble = memo(function Bubble({
  m,
  head,
  tail,
  mine,
  named,
  left,
  pop,
  Av,
  Name,
  who,
  hold,
  tap,
  jump,
  redo,
  drop,
}: BubbleProps) {
  const timer = useRef(0);
  const spot = useRef<[number, number]>([0, 0]);
  const press = !m.del && hold && !m.state;
  const short =
    !m.re &&
    !m.del &&
    [...m.b].length <= 3 &&
    /^\p{Extended_Pictographic}[\p{Extended_Pictographic}\u200d\ufe0f\u{1f3fb}-\u{1f3ff}]*$/u.test(m.b);
  const bubble = (
    <div
      className={`bb ${head && !short ? 't' : ''} ${m.del ? 'del' : ''} ${short ? 'only' : ''}`}
      tabIndex={press ? -1 : undefined}
      onKeyDown={
        press
          ? (e) => {
              if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                hold(m);
              }
            }
          : undefined
      }
      onClick={press && tap ? () => hold(m) : undefined}
      onContextMenu={
        press
          ? (e) => {
              e.preventDefault();
              hold(m);
            }
          : undefined
      }
      onPointerDown={
        press && !tap
          ? (e) => {
              if (e.pointerType === 'mouse') return;
              spot.current = [e.clientX, e.clientY];
              timer.current = window.setTimeout(() => {
                timer.current = 0;
                hold(m);
              }, 380);
            }
          : undefined
      }
      onPointerMove={(e) => {
        if (timer.current && Math.hypot(e.clientX - spot.current[0], e.clientY - spot.current[1]) > 9) clearTimeout(timer.current);
      }}
      onPointerUp={() => clearTimeout(timer.current)}
      onPointerCancel={() => clearTimeout(timer.current)}
    >
      {m.re && (
        <button type="button" className="quote" onClick={() => jump?.(m.re!.id)}>
          <b>{m.re.n}</b>
          <span>{m.re.b}</span>
        </button>
      )}
      {m.del ? (m.del === 'staff' ? '직원이 가린 글이에요' : '지운 글이에요') : rich(m.b)}
    </div>
  );
  const failed = m.state && m.state !== 'sending';
  const meta = (tail || failed || !!left) && (
    <span className="tm">
      {!!left && <b className="unread">{left}</b>}
      {failed ? (
        <span className="failed">
          <button type="button" onClick={() => redo?.(m)}>
            다시 보내기
          </button>
          <button type="button" aria-label="보내지 않고 지우기" onClick={() => drop?.(m)}>
            <Icon i="close" />
          </button>
        </span>
      ) : m.state === 'sending' ? null : (
        tail && clock(m.at)
      )}
    </span>
  );
  if (mine) {
    return (
      <div className={`me l ${head ? 'head' : ''} ${pop ? 'born' : ''}`} data-id={m.id}>
        {meta}
        {bubble}
      </div>
    );
  }
  const staff = !m.who;
  return (
    <div className={`row ${staff ? 'st' : ''} ${head ? 'head' : ''} ${pop ? 'born' : ''}`} data-id={m.id}>
      <div className="side">
        {head &&
          (staff ? (
            <StaffFace />
          ) : (
            <button type="button" aria-label={`${m.who!.nick} 프로필`} onClick={() => who?.(m.who!.id)}>
              <Av who={m.who!} />
            </button>
          ))}
      </div>
      <div>
        {head && named && (
          <div className="n">
            <Name m={m} />
          </div>
        )}
        <div className="l">
          {bubble}
          {meta}
        </div>
      </div>
    </div>
  );
});

export const StaffFace = ({ size = 42 }: { size?: number }) => (
  <span className="av staff" style={{ '--s': `${size}px` } as React.CSSProperties}>
    <i className="g">직원</i>
  </span>
);

export function CheersLine({ list, big, name }: { list: Line[]; big: boolean; name: (m: Line) => string }) {
  // 최근 건배 참여자만 표시
  const at = list.at(-1)!.at;
  const names = [...new Set((big ? list.filter((m) => at - m.at < 90_000) : list).map(name))];
  const size = Math.min(1 + names.length * 0.06, 1.35);
  return (
    <div className={`cheers ${big ? '' : 'old'}`} data-id={list.at(-1)!.id} style={{ '--k': size } as React.CSSProperties}>
      <Burst key={list.length} />
      <p>{names.length > 2 ? `${names.slice(0, 2).join(', ')} 외 ${names.length - 2}명` : names.join(', ')}</p>
    </div>
  );
}

export const EnterLine = ({ t, pips }: { t: number; pips?: ReactNode }) => (
  <div className="note">
    <Plate n={t} size={18} />번 테이블 입장 {pips}
  </div>
);

/** 이전 메시지 탐색 중 자동 스크롤 일시 정지 */
export function Scroller({
  items,
  render,
  tail,
  older,
  bottom,
  away,
  head,
  last,
  mineLast,
}: {
  items: Item[];
  render: (it: Item, i: number) => ReactNode;
  tail?: ReactNode;
  head?: ReactNode;
  older?: () => void;
  /** 목록 하단 도달 시 호출 */
  bottom?: () => void;
  /** 이전 대화 탐색 상태 변경 */
  away?: (up: boolean) => void;
  last: Line | undefined;
  mineLast: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const keep = useRef<{ h: number; top: number; first: number | undefined }>({ h: 0, top: 0, first: undefined });
  const [fresh, setFresh] = useState(0);
  const firstOf = (it?: Item) => (it ? (it.t === 'cheers' ? it.list[0]!.id : it.m.id) : undefined);
  const first = firstOf(items.find((i) => (firstOf(i) ?? -1) > 0));
  const down = useCallback(() => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  const lastKey = last?.cid ?? last?.id;
  const was = useRef(lastKey);
  useLayoutEffect(() => {
    const el = box.current!;
    const k = keep.current;
    if (k.first !== undefined && first !== undefined && first < k.first && !stuck.current)
      el.scrollTop = k.top + (el.scrollHeight - k.h);
    // 직접 전송한 경우에만 하단 이동 강제
    if (mineLast && was.current !== lastKey && !stuck.current) {
      stuck.current = true;
      away?.(false);
    }
    was.current = lastKey;
    if (stuck.current) down();
    keep.current = { h: el.scrollHeight, top: el.scrollTop, first };
  }, [items, first, mineLast, lastKey, away, down, tail]);

  useEffect(() => {
    if (stuck.current) {
      setFresh(0);
      bottom?.();
    } else if (lastKey !== undefined) setFresh((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastKey]);

  useEffect(() => () => away?.(false), [away]);
  useEffect(() => {
    // 키보드 및 이미지 로딩에 따른 하단 위치 보정
    const ro = new ResizeObserver(() => stuck.current && down());
    ro.observe(box.current!);
    ro.observe(inner.current!);
    return () => ro.disconnect();
  }, [down]);

  const scroll = () => {
    const el = box.current!;
    const low = el.scrollHeight - el.scrollTop - el.clientHeight < 70;
    if (low !== stuck.current) away?.(!low);
    stuck.current = low;
    keep.current.top = el.scrollTop;
    keep.current.h = el.scrollHeight;
    if (stuck.current && fresh) setFresh(0);
    if (stuck.current) bottom?.();
    if (el.scrollTop < 300) older?.();
  };

  /** 길게 누르기 또는 방향키와 Enter로 메뉴 열기 */
  const pick = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const all = [...inner.current!.querySelectorAll<HTMLElement>('.bb[tabindex]')];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to = i < 0 ? all.at(-1) : all[i + (e.key === 'ArrowUp' ? -1 : 1)];
    if (!to) return;
    e.preventDefault();
    to.focus();
  };

  return (
    <div className="thread">
      <div
        className="scroll"
        ref={box}
        onScroll={scroll}
        onKeyDown={pick}
        tabIndex={0}
        aria-label="대화. 위아래 화살표로 글을 고르고 Enter로 메뉴를 열어요"
      >
        <div className="list" ref={inner} role="log">
          {head}
          {useMemo(() => items.map(render), [items, render])}
          {tail}
        </div>
      </div>
      {fresh > 0 && (
        <button
          type="button"
          className="newer"
          onClick={() => {
            stuck.current = true;
            away?.(false);
            setFresh(0);
            down();
            bottom?.();
          }}
        >
          새 글 {fresh}개 <Icon i="down" />
        </button>
      )}
    </div>
  );
}

/** 답장 원문 위치 이동 및 강조 */
export function jumpTo(id: number) {
  const el = document.querySelector<HTMLElement>(`.thread [data-id="${id}"]`);
  if (!el) return false;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  return true;
}
