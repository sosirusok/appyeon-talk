import { useEffect, useState } from 'react';
import { two } from '../../shared/rules';
import type { AdmTable } from '../../shared/types';
import { now, useTick } from '../lib/util';
import { Pips } from '../ui/brand';
import { Icon } from '../ui/icons';
import { Btn, confirm, Sheet } from '../ui/kit';
import { Head } from './bits';
import { a, awayFor, calls, clear, isOpen, partyOf, placeOf, undo, type Adm } from './state';

type State = 'off' | 'lock' | 'on' | 'away' | 'call' | 'ask';
function stateOf(s: Adm, t: AdmTable): State {
  if (s.handovers.some((h) => h.no === t.no && isOpen(h))) return 'ask';
  if (!t.sid) return t.lock ? 'lock' : 'off';
  if (calls(s).some((r) => placeOf(s, r) === t.no)) return 'call';
  return awayFor(s, t.no) ? 'away' : 'on';
}
const LEGEND: [State, string][] = [
  ['call', '호출'],
  ['ask', '자리 확인'],
  ['away', '나간 듯'],
];

export function Board() {
  useTick(20_000);
  const tables = a((s) => s.tables);
  const [n, party] = a((s) => [Object.keys(s.members).length, s.tables.filter((t) => t.sid).length]);
  const states = a((s) => s.tables.map((t) => stateOf(s, t)));
  const branch = a((s) => s.conf.branch || s.conf.shop);
  const code = a((s) => (s.conf.entry ? s.code : ''));
  const closed = a((s) => s.conf.closedDay === s.day);
  const idle = a((s) => s.conf.idle);
  const [only, setOnly] = useState<State | null>(null);
  const count = (k: State) => states.filter((x) => x === k).length;
  useEffect(() => {
    if (only && !count(only)) setOnly(null);
  });
  return (
    <div className="page staff-board">
      <Head t="테이블 현황">
        <span className={closed ? 'staff-status ended' : 'staff-status'}>{branch}</span>
      </Head>
      <dl className="tally">
        <div>
          <dt>이용 중</dt>
          <dd>
            <b>{party}</b>팀
          </dd>
        </div>
        <div>
          <dt>입장 인원</dt>
          <dd>
            <b>{n}</b>명
          </dd>
        </div>
        <div>
          <dt>빈 테이블</dt>
          <dd>
            <b>{count('off')}</b>개
          </dd>
        </div>
        {code && (
          <div className="codebox">
            <dt>입장 코드</dt>
            <dd>
              <b>{code}</b>
            </dd>
          </div>
        )}
      </dl>
      {closed && (
        <p className="closed">
          <Icon i="lock" />
          오늘 영업을 마감했어요. 다시 받으려면 설정에서 입장을 열어 주세요.
        </p>
      )}
      <div className="filters" role="group" aria-label="테이블 강조">
        <button type="button" className="all" aria-pressed={only === null} onClick={() => setOnly(null)}>
          전체 <b>{tables.length}</b>
        </button>
        {LEGEND.map(([k, t]) => (
          <button key={k} type="button" className={k} aria-pressed={only === k} disabled={!count(k)} onClick={() => setOnly(only === k ? null : k)}>
            {t} <b>{count(k)}</b>
          </button>
        ))}
      </div>
      {only === 'away' && (
        <Btn
          className="bulk"
          tone="white"
          onClick={async () => {
            // 확인 시점의 팀 ID 보존
            const list = tables.flatMap((t, i) => (states[i] === 'away' && t.sid ? [{ no: t.no, sid: t.sid }] : []));
            const nos = list.map((t) => t.no);
            if (
              await confirm({
                title: `${nos.join('번, ')}번을 비울까요?`,
                body: `모두 화면을 끈 지 ${idle}분이 넘은 테이블이에요. 1분 안에는 되돌릴 수 있어요.`,
                yes: '모두 비우기',
              })
            )
              void clear(list);
          }}
        >
          나간 듯한 {count('away')}곳 모두 비우기
        </Btn>
      )}
      <div className="floor">
        {tables.map((t, i) => (
          <Cell key={t.no} t={t} st={states[i]!} dim={!!only && states[i] !== only} />
        ))}
      </div>
    </div>
  );
}

const hm = (ms: number) => {
  const m = Math.max(0, Math.floor(ms / 60_000));
  return `${Math.floor(m / 60)}:${two(m % 60)}`;
};
const SAY: Record<State, string> = { off: '비어 있음', lock: '사용 안 함', on: '이용 중', away: '나간 듯', call: '직원 호출', ask: '자리 확인' };

/** 중복 터치 판정용 시각 */
let opened = 0;

function Cell({ t, st, dim }: { t: AdmTable; st: State; dim: boolean }) {
  const [m, f] = a((s) => {
    const p = partyOf(s, t.no);
    return [p.filter((x) => x.g === 'm').length, p.filter((x) => x.g === 'f').length];
  });
  const sel = a((s) => s.sel?.k === 'table' && s.sel.no === t.no);
  const post = a((s) => s.posts.some((p) => p.t === t.no));
  return (
    <button
      type="button"
      aria-pressed={sel}
      className={`cell ${st === 'lock' ? 'shut' : st} ${sel ? 'sel' : ''} ${dim ? 'dim' : ''}`}
      aria-label={`${t.no}번 테이블, ${SAY[st]}${t.sid ? `, 남자 ${m}명 여자 ${f}명` : ''}`}
      onClick={() => {
        if (sel && performance.now() - opened < 400) return;
        opened = performance.now();
        a.set({ sel: sel ? null : { k: 'table', no: t.no } });
      }}
    >
      <b className="g">{two(t.no)}</b>
      {/* 빈 테이블 번호 정렬용 여백 */}
      {t.sid ? (
        <>
          <Pips m={m} f={f} />
          <time>{st === 'call' ? '호출' : st === 'ask' ? '확인' : st === 'away' ? '나간 듯' : hm(now() - t.at)}</time>
        </>
      ) : (
        <>
          <span className="pips" />
          <time>{st === 'lock' ? <Icon i="lock" /> : st === 'ask' && '확인'}</time>
        </>
      )}
      {post && st === 'on' && <Icon i="post" className="fl" />}
    </button>
  );
}

/** 최근 퇴장 취소 목록 */
export function Undos() {
  const all = a((s) => s.undos);
  useTick(1000, !!all.length);
  const [pick, setPick] = useState(false);
  const list = all.filter((u) => u.until - now() > 2000).sort((x, y) => x.no - y.no);
  const nos = list.map((u) => u.no);
  // 취소 대상이 한 건 이하면 목록 접기
  const many = nos.length > 1;
  useEffect(() => {
    if (!many) setPick(false);
  }, [many]);
  if (!list.length) return null;
  return (
    <div className="undos" role="status">
      <span>{nos.length > 5 ? `${nos.length}곳을 비웠어요` : `${nos.join('·')}번을 비웠어요`}</span>
      <button type="button" onClick={() => (many ? setPick(true) : void undo(list))}>
        되돌리기
      </button>
      {pick && many && (
        <Sheet close={() => setPick(false)} title="어디를 되돌릴까요?">
          {(shut) => (
            <>
              <div className="picks">
                {list.map((u) => (
                  <button
                    key={u.sid}
                    type="button"
                    className="g"
                    onClick={() => {
                      shut();
                      void undo([u]);
                    }}
                  >
                    {two(u.no)}
                  </button>
                ))}
              </div>
              <Btn
                big
                tone="line"
                onClick={() => {
                  shut();
                  void undo(list);
                }}
              >
                모두 되돌리기
              </Btn>
            </>
          )}
        </Sheet>
      )}
    </div>
  );
}
