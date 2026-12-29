import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MAX } from '../../shared/rules';
import type { Msg } from '../../shared/types';
import { onHide, tab } from '../lib/again';
import { now, useTick } from '../lib/util';
import { Cheers, Icon } from './icons';
import { toast } from './kit';

/** 화면 간 유지되는 임시 메시지 */
export const drafts = new Map(tab.get<[string, string][]>('drafts'));
onHide(() =>
  tab.set(
    'drafts',
    [...drafts].filter(([, b]) => b.trim()),
  ),
);

/**
 * 한글 조합 중 전송 오류를 줄이기 위한 비제어 입력.
 * 전송 직후 조합 중인 마지막 글자의 중복 삽입 방지.
 */
export function Composer({
  send,
  cheers,
  ph,
  typing,
  reply,
  unreply,
  lock,
  chips,
  menu,
  keep,
  until = 0,
}: {
  send: (b: string) => void;
  cheers?: () => void;
  ph: string;
  typing?: () => void;
  reply?: Msg;
  unreply?: () => void;
  /** 입력 제한 안내 */
  lock?: ReactNode;
  chips?: readonly string[];
  /** 빠른 응답 메뉴 안내 */
  menu?: string | false;
  /** 임시 메시지 저장 키 */
  keep: string;
  /** 천천히 모드에서 다음 글을 보낼 수 있는 시각 */
  until?: number;
}) {
  const el = useRef<HTMLTextAreaElement>(null);
  const [has, setHas] = useState(false);
  const just = useRef<{ b: string; at: number }>({ b: '', at: 0 });
  const told = useRef(0);
  const left = Math.max(0, Math.ceil((until - now()) / 1000));
  useTick(250, left > 0);
  const soon = () => {
    const n = Math.ceil((until - now()) / 1000);
    if (n > 0) toast(`${n}초 뒤에 보낼 수 있어요`);
    return n > 0;
  };

  const fit = () => {
    const t = el.current;
    if (!t) return;
    t.style.height = '0';
    t.style.height = `${Math.min(t.scrollHeight, 116)}px`;
    setHas(!!t.value.trim());
  };
  useEffect(() => {
    if (el.current) el.current.value = drafts.get(keep) ?? '';
    fit();
  }, [keep, !!lock]);
  useEffect(() => {
    if (reply) el.current?.focus();
  }, [reply]);

  const go = () => {
    const t = el.current!;
    const b = t.value.trim();
    if (!b || soon()) return;
    just.current = { b, at: Date.now() };
    t.value = '';
    drafts.delete(keep);
    told.current = 0;
    fit();
    send(b);
    t.focus();
  };

  if (lock) return <div className="lock">{lock}</div>;
  return (
    <div className="composer">
      {reply && (
        <div className="replying">
          <Icon i="reply" />
          <span>
            <b>{reply.who ? `${reply.who.nick}님에게 답장` : '직원에게 답장'}</b>
            {reply.b}
          </span>
          <button type="button" aria-label="답장 취소" onClick={unreply}>
            <Icon i="close" />
          </button>
        </div>
      )}
      {chips && !has && (
        <div className={`chips ${menu ? 'menu' : ''}`}>
          {menu && menu.trim() && <p>{menu}</p>}
          {chips.map((c) => (
            <button key={c} type="button" onClick={() => send(c)}>
              {c}
            </button>
          ))}
        </div>
      )}
      <div className="field">
        {cheers && (
          <button
            type="button"
            className="rnd clink"
            aria-label="짠!"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => soon() || cheers()}
          >
            <Cheers />
          </button>
        )}
        <textarea
          ref={el}
          rows={1}
          maxLength={MAX.msg}
          placeholder={ph}
          aria-label={ph}
          enterKeyHint="send"
          autoComplete="off"
          onInput={(e) => {
            const t = e.currentTarget;
            const j = just.current;
            if (Date.now() - j.at < 150 && t.value && j.b.endsWith(t.value)) t.value = '';
            drafts.set(keep, t.value);
            fit();
            if (typing && t.value && Date.now() - told.current > 2500) {
              told.current = Date.now();
              typing();
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              go();
            }
          }}
        />
        <button
          type="button"
          className="rnd send"
          aria-label={left ? `${left}초 뒤에 보내기` : '보내기'}
          disabled={!has || left > 0}
          onPointerDown={(e) => e.preventDefault()}
          onClick={go}
        >
          {left ? <b>{left}</b> : <Icon i="send" />}
        </button>
      </div>
    </div>
  );
}
