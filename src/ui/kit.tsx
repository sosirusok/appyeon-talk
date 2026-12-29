import { useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { useLayer } from '../lib/nav';
import { create } from '../lib/store';
import { why } from '../lib/words';
import { Icon, type IconName } from './icons';

// 하단 시트

export function Sheet({
  close,
  children,
  title,
  label,
  tone = 'white',
  tall,
}: {
  close: () => void;
  children: ReactNode | ((shut: () => void) => ReactNode);
  title?: string;
  /** 제목 없는 시트의 접근성 레이블 */
  label?: string;
  tone?: 'white' | 'blue' | 'red';
  tall?: boolean;
}) {
  const [out, setOut] = useState(false);
  const [dy, setDy] = useState(0);
  const from = useRef<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const shut = () => {
    if (done.current) return;
    done.current = true;
    setOut(true);
    setTimeout(close, 190);
  };
  useLayer(box, shut);
  return (
    <div className={`veil ${out ? 'out' : ''}`} onClick={(e) => e.target === e.currentTarget && shut()}>
      <div
        ref={box}
        className={`sheet ${tone} ${tall ? 'tall' : ''} ${out ? 'out' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title ?? label}
        tabIndex={-1}
        style={dy ? { transform: `translateY(${dy}px)`, transition: 'none' } : undefined}
      >
        <div
          className="grip"
          onPointerDown={(e) => {
            from.current = e.clientY;
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => from.current !== null && setDy(Math.max(0, e.clientY - from.current))}
          onPointerUp={() => {
            from.current = null;
            if (dy > 80) shut();
            else setDy(0);
          }}
          onPointerCancel={() => {
            from.current = null;
            setDy(0);
          }}
        >
          <i />
          {title && <h2>{title}</h2>}
          <button type="button" className="x" aria-label="닫기" onPointerDown={(e) => e.stopPropagation()} onClick={shut}>
            <Icon i="close" />
          </button>
        </div>
        <div className="sheet-in">{typeof children === 'function' ? children(shut) : children}</div>
      </div>
    </div>
  );
}

// 확인 창

interface Q {
  title: string;
  body?: string;
  yes: string;
  no?: string;
  danger?: boolean;
  done(ok: boolean | null): void;
}
const asks = create<{ q: Q | null }>({ q: null });
/** 거절 시 false, 미선택 종료 시 null */
export const confirm = (q: Omit<Q, 'done'>) => new Promise<boolean | null>((done) => asks.set({ q: { ...q, done } }));

export function Confirm() {
  const q = asks((s) => s.q);
  if (!q) return null;
  return <ConfirmBox key={q.title} q={q} />;
}
function ConfirmBox({ q }: { q: Q }) {
  const box = useRef<HTMLDivElement>(null);
  const end = (ok: boolean | null) => {
    asks.set({ q: null });
    q.done(ok);
  };
  useLayer(box, () => end(null));
  return (
    <div className="veil mid" onClick={(e) => e.target === e.currentTarget && end(null)}>
      <div ref={box} className="pop" role="alertdialog" aria-modal="true" aria-label={q.title} tabIndex={-1}>
        <h2>{q.title}</h2>
        {q.body && <p>{q.body}</p>}
        <div className="two">
          <Btn tone="line" onClick={() => end(false)}>
            {q.no ?? '취소'}
          </Btn>
          {/* 되돌릴 수 없는 동작의 Enter 실행 방지 */}
          <Btn tone={q.danger ? 'red' : 'ink'} onClick={() => end(true)} data-first={q.danger ? undefined : ''}>
            {q.yes}
          </Btn>
        </div>
      </div>
    </div>
  );
}

// 알림

interface T {
  id: number;
  text: string;
  tone: 'ink' | 'red' | 'lemon';
  act?: { label: string; run(): void };
  ms: number;
}
const toasts = create<{ list: T[] }>({ list: [] });
let tid = 0;
export function toast(text: string, o: { tone?: T['tone']; act?: T['act']; ms?: number } = {}) {
  const t: T = { id: ++tid, text, tone: o.tone ?? 'ink', act: o.act, ms: o.ms ?? (o.act ? 6000 : 2400) };
  // 새 알림으로 기존 알림 교체
  toasts.set((s) => ({ list: [...s.list.filter((x) => x.text !== text && x.ms > 4000), t].slice(-2) }));
  setTimeout(() => toasts.set((s) => ({ list: s.list.filter((x) => x.id !== t.id) })), t.ms);
  return t.id;
}
export const oops = (e: unknown) => void toast(why(e), { tone: 'red' });
export const untoast = (id: number) => toasts.set((s) => ({ list: s.list.filter((x) => x.id !== id) }));
/** 퇴장 시 이전 알림 제거 */
export const hush = () => toasts.set({ list: [] });

export function Toasts() {
  const list = toasts((s) => s.list);
  return (
    <div className="toasts" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`}>
          <span>{t.text}</span>
          {t.act && (
            <button
              type="button"
              onClick={() => {
                untoast(t.id);
                t.act!.run();
              }}
            >
              {t.act.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

// 버튼

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: 'lemon' | 'ink' | 'line' | 'red' | 'white';
  big?: boolean;
  i?: IconName;
  busy?: boolean;
};
export function Btn({ tone = 'lemon', big, i, busy, children, className = '', ...p }: BtnProps) {
  return (
    <button
      type="button"
      {...p}
      disabled={p.disabled || busy}
      className={`btn ${tone} ${big ? 'big' : ''} ${busy ? 'busy' : ''} ${className}`}
    >
      {i && <Icon i={i} />}
      {children}
    </button>
  );
}

export function Toggle({
  on,
  set,
  label,
  note,
  disabled,
}: {
  on: boolean;
  set: (v: boolean) => void;
  label: string;
  note?: string;
  disabled?: boolean;
}) {
  return (
    <button type="button" role="switch" aria-checked={on} className="row-btn toggle" disabled={disabled} onClick={() => set(!on)}>
      <span>
        {label}
        {note && <small>{note}</small>}
      </span>
      <i data-on={on || undefined}>
        <b />
      </i>
    </button>
  );
}

export function Stepper({
  n,
  set,
  min = 0,
  max = 20,
  label,
  tone,
}: {
  n: number;
  set: (n: number) => void;
  min?: number;
  max?: number;
  label: string;
  tone?: 'm' | 'f';
}) {
  return (
    <div className={`stepper ${tone ?? ''}`} role="group" aria-label={label}>
      <span>{label}</span>
      <button type="button" aria-label={`${label} 줄이기`} disabled={n <= min} onClick={() => set(n - 1)}>
        <Icon i="minus" />
      </button>
      <b className="g">{n}</b>
      <button type="button" aria-label={`${label} 늘리기`} disabled={n >= max} onClick={() => set(n + 1)}>
        <Icon i="plus" />
      </button>
    </div>
  );
}

export function Pick<T extends string>({
  v,
  set,
  list,
  label,
}: {
  v: T;
  set: (v: T) => void;
  list: readonly (readonly [T, ReactNode])[];
  label: string;
}) {
  return (
    <div className="pick" role="radiogroup" aria-label={label} style={{ '--n': list.length } as CSSProperties}>
      {list.map(([k, t]) => (
        <button key={k} type="button" role="radio" aria-checked={v === k} data-k={k} onClick={() => set(k)}>
          {t}
        </button>
      ))}
    </div>
  );
}

/** 동작 없는 메뉴 항목은 텍스트로 표시 */
export function Row({
  i,
  children,
  note,
  onClick,
  danger,
  end,
}: {
  i: IconName;
  children: ReactNode;
  note?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  end?: ReactNode;
}) {
  const body = (
    <>
      <Icon i={i} />
      <span>
        {children}
        {note && <small>{note}</small>}
      </span>
      {end}
    </>
  );
  if (!onClick) return <div className="row-btn still">{body}</div>;
  return (
    <button type="button" className={`row-btn ${danger ? 'danger' : ''}`} onClick={onClick}>
      {body}
    </button>
  );
}
