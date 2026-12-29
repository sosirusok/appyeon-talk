import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { TABLES, two } from '../../shared/rules';
import type { AdmMember, Msg, Report } from '../../shared/types';
import { useLayer } from '../lib/nav';
import { ago, clock, now, span, useTick } from '../lib/util';
import { Composer } from '../ui/Composer';
import { Plate } from '../ui/brand';
import { Avatar } from '../ui/face';
import { Icon } from '../ui/icons';
import { Btn, confirm, Row, Sheet, Toggle } from '../ui/kit';
import { arrange, Bubble, Scroller, type Item } from '../ui/Thread';
import { LiveAv, LiveName, Named, pickWho } from './bits';
import { a, awayFor, call, clear, finish, hands, isOpen, load, partyOf, run, say, talk, type Hands, type Sel } from './state';
import { useStill } from './still';

const back = () => a.set({ sel: null });

/** 데스크톱 사이드 패널 및 모바일 상세 화면 */
export function Detail({ sel, over }: { sel: Sel; over?: boolean }) {
  // 선택 변경 시 처리 상태 초기화
  const body =
    sel.k === 'table' ? (
      <TablePanel key={sel.no} no={sel.no} />
    ) : sel.k === 'room' ? (
      <RoomPanel key={sel.id} id={sel.id} />
    ) : (
      <ReportPanel key={sel.id} id={sel.id} />
    );
  return over ? <Over>{body}</Over> : body;
}
function Over({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const at = useRef(performance.now());
  useLayer(box, back);
  return (
    <div
      ref={box}
      className="over"
      role="dialog"
      aria-modal="true"
      aria-label="자세히 보기"
      tabIndex={-1}
      onClickCapture={(e) => {
        // 상세 화면 중복 터치 방지
        if (e.detail && performance.now() - at.current < 350) {
          e.stopPropagation();
          e.preventDefault();
        }
      }}
    >
      {children}
    </div>
  );
}
const Top = ({ children }: { children: ReactNode }) => (
  <header className="ptop">
    <button type="button" className="ib" aria-label="닫기" onClick={back}>
      <Icon i="back" />
    </button>
    {children}
  </header>
);

// 테이블

const statusOf = (m: AdmMember) => {
  if (m.mute && m.mute > now()) return `대화 금지 ${span((m.mute - now()) / 60_000)} 남음`;
  if (m.on) return '지금 보는 중';
  const gap = now() - m.seen;
  return gap < 60_000 ? '방금까지 봄' : `${span(gap / 60_000)} 전에 봄`;
};

function TablePanel({ no }: { no: number }) {
  useTick(15_000);
  const t = a((s) => s.tables.find((x) => x.no === no))!;
  const party = a((s) => partyOf(s, no));
  const post = a((s) => s.posts.find((p) => p.t === no));
  const all = a((s) => s.handovers.filter((h) => h.no === no));
  const waits = hands(all.filter(isOpen));
  const { list, on } = useStill(waits.map((h) => h.k));
  const away = a((s) => awayFor(s, no) > 0);
  const [move, setMove] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <section className="panel">
      <Top>
        <Plate n={no} size={52} tone="ink" />
        <div>
          <h2>{no}번 테이블</h2>
          <p>{t.sid ? `${span((now() - t.at) / 60_000)}째 · ${party.length}명` : t.lock ? '사용 안 함' : '비어 있어요'}</p>
        </div>
      </Top>
      <div className="pbody" {...on}>
        {list.map(({ id, gone }) => {
          const h = hands(all.filter((x) => isOpen(x) !== !!gone)).find((x) => x.k === id);
          return h && <Hand key={id} h={h} gone={!!gone} />;
        })}
        {t.sid && (
          <>
            {away && <p className="tip">모두 화면을 끈 지 {span(awayFor(a.get(), no) / 60_000)} 지났어요. 계산하고 나갔는지 봐 주세요.</p>}
            <Btn
              big
              tone={away ? 'lemon' : 'ink'}
              busy={busy}
              onClick={() => {
                setBusy(true);
                void clear([{ no, sid: t.sid! }]).finally(() => setBusy(false));
              }}
            >
              계산 끝, 자리 비우기
            </Btn>
            <p className="under">이 테이블 손님이 바로 퇴장돼요. 1분 안에는 되돌릴 수 있어요.</p>
            <ul className="crew">
              {party.map((m) => (
                <li key={m.id}>
                  <button type="button" onClick={() => pickWho(m.id)}>
                    <Avatar who={m} size={44} />
                    <span>
                      <b>{m.nick}</b>
                      <small className={m.on ? 'on' : ''}>{statusOf(m)}</small>
                    </span>
                    {m.warn > 0 && <em>신고 {m.warn}</em>}
                    <Icon i="next" />
                  </button>
                </li>
              ))}
            </ul>
            {t.line && (
              <div className="fact">
                <h3>한마디</h3>
                <p>{t.line}</p>
              </div>
            )}
            {post && (
              <div className="fact">
                <h3>모집글</h3>
                <p>{post.title}</p>
                <button type="button" onClick={() => void run(call('unpost', { id: post.id }), '모집글을 내렸어요')}>
                  내리기
                </button>
              </div>
            )}
          </>
        )}
        <div className="acts">
          {t.sid && (
            <Row i="swap" note="빈자리면 이동, 손님이 있으면 합석" onClick={() => setMove(t.sid)}>
              다른 테이블로 옮기기
            </Row>
          )}
          <Toggle on={t.lock} set={(lock) => void run(call('lock', { no, lock }))} label="이 테이블 쓰지 않기" note="QR을 찍어도 들어올 수 없어요" />
        </div>
      </div>
      {move && <MoveSheet from={no} sid={move} close={() => setMove(null)} />}
    </section>
  );
}

function MoveSheet({ from, sid, close }: { from: number; sid: string; close: () => void }) {
  const at = a((s) => Object.fromEntries(s.tables.map((t) => [t.no, t.sid])));
  const shutNos = a((s) => s.tables.filter((t) => t.lock && t.no !== from).map((t) => t.no));
  const going = useRef(false);
  return (
    <Sheet close={close} title={`${from}번을 어디로 옮길까요?`}>
      {(shut) => (
        <>
          <p className="under">보라색 번호를 고르면 그 자리에 있는 손님과 합석해요.</p>
          <div className="picks">
            {Array.from({ length: TABLES }, (_, i) => i + 1).map((n) => (
              <button
                key={n}
                type="button"
                className={`g ${shutNos.includes(n) ? 'shut' : at[n] ? 'on' : ''}`}
                disabled={n === from || shutNos.includes(n)}
                aria-label={`${n}번, ${shutNos.includes(n) ? '사용 안 함' : n === from ? '현재 테이블' : at[n] ? '합석' : '빈자리'}`}
                onClick={async () => {
                  if (going.current) return;
                  going.current = true;
                  const into = at[n] ?? null;
                  const yes = !into || (await confirm({ title: `${n}번 손님과 합석할까요?`, body: '두 테이블이 한 팀이 돼요.', yes: '합석' }));
                  if (yes && (await run(call('seat', { from, to: n, sid, into }), into ? `${n}번에 합석했어요` : `${n}번으로 옮겼어요`))) {
                    shut();
                    // 시트 종료 후 새 좌석 표시
                    setTimeout(() => a.set({ sel: { k: 'table', no: n } }), 200);
                  } else going.current = false;
                }}
              >
                {two(n)}
                {shutNos.includes(n) && <Icon i="lock" />}
              </button>
            ))}
          </div>
        </>
      )}
    </Sheet>
  );
}

/** 자리 교대 및 재입장 요청 */
export function Hand({ h: live, gone }: { h: Hands; gone?: boolean }) {
  useTick(1000, !gone);
  const seated = a((s) => s.tables.find((t) => t.no === live.no)!.sid);
  const [busy, setBusy] = useState<boolean | null>(null);
  // 버튼만 처리 결과로 교체
  const keep = useRef({ h: live, cur: seated });
  if (!gone) keep.current = { h: live, cur: seated };
  const { h, cur } = keep.current;
  const left = Math.max(0, Math.ceil((h.until - now()) / 1000));
  const who = h.nicks.length > 1 ? `${h.nicks[0]} 외 ${h.nicks.length - 1}명` : h.nicks[0];
  // 재입장 요청자와 현재 팀의 자리 중복
  const swap = h.kind === 'back' && h.mode === 'new' && !!cur;
  const [yes, no, yesDone, noDone] =
    h.kind === 'new'
      ? ['새 손님으로 바꾸기', '앞 손님 그대로', '새 손님으로 바꿨어요', '앞 손님을 그대로 뒀어요']
      : swap
        ? ['앞 손님으로 바꾸기', '지금 손님 그대로', '앞 손님으로 바꿨어요', '지금 손님을 그대로 뒀어요']
        : ['들여보내기', '돌려보내기', '들여보냈어요', '돌려보냈어요'];
  const decide = async (clear: boolean) => {
    if (busy !== null) return;
    setBusy(clear);
    const names = partyOf(a.get(), h.no).map((m) => m.nick);
    const ok =
      !(clear && swap) ||
      (await confirm({
        title: `${h.no}번을 앞 손님으로 바꿀까요?`,
        body: `지금 앉아 있는 손님(${names.join(', ')})은 바로 퇴장돼요.`,
        yes: '바꾸기',
        danger: true,
      }));
    if (ok) await run(call('decide', { id: h.id, clear, cur: h.kind === 'back' ? cur : undefined }), clear ? yesDone : noDone);
    setBusy(null);
  };
  return (
    <div className={`hand ${gone ? 'fin' : ''}`}>
      {h.kind === 'new' ? (
        <p>
          <b>
            {h.no}번에 새 손님({who})이 왔어요.
          </b>{' '}
          <span>
            {h.state === 'asking'
              ? `앞 손님에게 묻고 있어요. ${left}초 뒤 저절로 넘어가요.`
              : h.state === 'claim'
                ? `앞 손님이 있다고 해서 QR을 다시 찍어 달라고 했어요. ${left}초 뒤 저절로 넘어가요.`
                : '앞 손님도 자리에 있대요. 보고 정해 주세요.'}
          </span>
        </p>
      ) : (
        <p>
          <b>
            {h.left && `${ago(h.left)} `}
            {h.no}번에서 {h.kick ? '내보낸' : '나간'} 손님({who})이 다시 들어오려고 해요.
          </b>{' '}
          <span>
            {h.mode === 'with'
              ? `지금 앉은 손님과 일행이래요.${h.kick ? ' 내보낸 손님이라 직원만 정할 수 있어요.' : ''}`
              : cur
                ? '지금은 다른 손님이 앉아 있어요. 누가 맞는지 보고 정해 주세요.'
                : '아직 자리에 있으면 들여보내 주세요. 하던 대화도 이어져요.'}
          </span>
        </p>
      )}
      {gone ? (
        <div className="res">
          {live.state === 'clear'
            ? h.kind === 'new' && seated === live.sid
              ? '일행이라고 해서 함께 앉았어요'
              : yesDone
            : live.state === 'stay'
              ? noDone
              : live.auto
                ? '기다리는 시간이 끝났어요'
                : '새로 온 손님이 돌아갔어요'}
        </div>
      ) : (
        <div>
          <Btn tone="ink" busy={busy === true} disabled={busy !== null} onClick={() => void decide(true)}>
            {yes}
          </Btn>
          <Btn tone="line" busy={busy === false} disabled={busy !== null} onClick={() => void decide(false)}>
            {no}
          </Btn>
        </div>
      )}
    </div>
  );
}

// 손님 상세

const MUTES = [
  [10, '10분'],
  [60, '1시간'],
  [720, '오늘 내내'],
] as const;

export function MemberSheet() {
  const id = a((s) => s.who);
  const m = a((s) => (id ? s.members[id] : undefined));
  if (!id) return null;
  return <MemberBox key={id} m={m} />;
}
function MemberBox({ m }: { m?: AdmMember }) {
  useTick(15_000);
  const [mode, setMode] = useState<'mute' | 'kick' | null>(null);
  const close = () => a.set({ who: null });
  if (!m)
    return (
      <Sheet close={close} label="손님 정보">
        <p className="gone">이미 나간 손님이에요</p>
      </Sheet>
    );
  const muted = m.mute && m.mute > now();
  const act = async (p: Promise<unknown>, done: string) => {
    if (await run(p, done)) close();
  };
  return (
    <Sheet close={close} label={`${m.t}테이블(${m.nick})`}>
      <div className="mhead">
        <Avatar who={m} size={72} />
        <div>
          <h2>
            {m.t}테이블({m.nick})
          </h2>
          <p>
            {statusOf(m)} · {clock(m.at)}에 입장{m.warn > 0 && ` · ${m.warn}명이 신고`}
          </p>
        </div>
      </div>
      {mode === 'mute' ? (
        <>
          <h3 className="ask">얼마나 막을까요?</h3>
          {MUTES.map(([min, t]) => (
            <Row key={min} i="mute" onClick={() => void act(call('mute', { who: m.id, min }), `${m.nick}님 대화를 막았어요`)}>
              {t}
            </Row>
          ))}
        </>
      ) : mode === 'kick' ? (
        <>
          <h3 className="ask">어떻게 내보낼까요?</h3>
          <Row
            i="exit"
            note="같은 자리로 다시 들어오려면 직원이 확인해야 해요"
            onClick={() => void act(call('kick', { who: m.id }), `${m.nick}님을 내보냈어요`)}
          >
            내보내기만
          </Row>
          <Row
            i="ban"
            danger
            note="12시간 동안 이 기기로 못 들어와요"
            onClick={() => void act(call('kick', { who: m.id, ban: 12 }), `${m.nick}님을 오늘 차단했어요`)}
          >
            내보내고 오늘 차단
          </Row>
          <Row
            i="ban"
            danger
            note="설정에서 풀 때까지 이 기기로 못 들어와요"
            onClick={() => void act(call('kick', { who: m.id, ban: 0 }), `${m.nick}님을 계속 차단했어요`)}
          >
            내보내고 계속 차단
          </Row>
          <p className="under">가입 없이 쓰는 채팅이라 기기로 알아봐요. 다른 휴대폰이나 브라우저로 다시 들어오면 설정에서 입장 코드를 켜 주세요.</p>
        </>
      ) : (
        <>
          <Row
            i="dm"
            onClick={() => {
              close();
              void talk(m.id);
            }}
          >
            메시지 보내기
          </Row>
          <Row i="table" onClick={() => a.set({ who: null, sel: { k: 'table', no: m.t } })}>
            {m.t}번 테이블 보기
          </Row>
          {muted ? (
            <Row i="sound" onClick={() => void act(call('mute', { who: m.id, min: 0 }), '다시 말할 수 있어요')}>
              대화 금지 풀기
            </Row>
          ) : (
            <Row i="mute" note="전체채팅과 1:1을 막아요. 직원 호출은 돼요" onClick={() => setMode('mute')}>
              대화 금지
            </Row>
          )}
          {m.photo && (
            <Row i="camera" onClick={() => void act(call('nophoto', { who: m.id }), '사진을 내렸어요')}>
              프로필 사진 내리기
            </Row>
          )}
          <Row i="edit" note="'손님1'처럼 바꿔요" onClick={() => void act(call('rename', { who: m.id }), '닉네임을 바꿨어요')}>
            닉네임 지우기
          </Row>
          <Row i="exit" danger onClick={() => setMode('kick')}>
            내보내기
          </Row>
        </>
      )}
    </Sheet>
  );
}

// 직원 호출 대화

const QUICK = ['네, 바로 갈게요', '잠시만 기다려 주세요', '카운터로 와 주세요'];
const EMPTY: never[] = [];

function RoomPanel({ id }: { id: string }) {
  const r = a((s) => s.rooms[id]);
  const log = a((s) => s.logs[id]);
  const who = r?.who[0];
  useEffect(() => void load(id), [id]);
  const items = useMemo(() => arrange(log?.list ?? EMPTY), [log]);
  const last = log?.list.at(-1);
  const render = useCallback(
    (it: Item) =>
      it.t === 'msg' ? (
        <Bubble
          key={it.m.cid ?? it.m.id}
          m={it.m}
          head={it.head}
          tail={it.tail}
          mine={!it.m.who}
          named={false}
          Av={LiveAv}
          Name={LiveName}
          who={pickWho}
        />
      ) : null,
    [],
  );
  if (!r || !who) return null;
  return (
    <section className="panel talkp">
      <Top>
        <LiveAv who={who} size={44} />
        <div>
          <h2>
            <Named who={who} />
          </h2>
          <p>{r.end ? (r.todo ? '먼저 나갔지만 일행이 앉아 있어요' : '자리를 떠난 손님') : r.todo ? '답을 기다리고 있어요' : '처리했어요'}</p>
        </div>
        {r.todo && (
          <Btn tone="ink" i="check" onClick={() => void finish(r).then((ok) => ok && back())}>
            처리 완료
          </Btn>
        )}
      </Top>
      <Scroller items={items} render={render} last={last} mineLast={!!last && !last.who} older={log?.more ? () => void load(id, 'older') : undefined} />
      <Composer keep={`a:${id}`} ph="손님에게 답하기" send={(b) => void say(id, b)} chips={QUICK} lock={r.end && <b>손님이 자리를 떠났어요</b>} />
    </section>
  );
}

// 신고

export const PLACE: Record<Report['place'], string> = { lobby: '전체채팅', dm: '1:1 채팅', profile: '프로필', post: '모집글' };

const lineOf = (m: Msg) => (m.del ? '(지운 글)' : m.k === 'cheers' ? '짠!' : m.b);

function ReportPanel({ id }: { id: string }) {
  const r = a((s) => s.reports.find((x) => x.id === id));
  const live = a((s) => (r?.target ? s.members[r.target.id] : undefined));
  if (!r) return null;
  const said = r.msg ? r.ctx.find((m) => m.id === r.msg) : undefined;
  const end = async (act: string, p?: Promise<unknown>, ban?: number) => {
    if (p && !(await run(p))) return;
    if (await run(call('resolve', { id, act, ban }), '신고를 처리했어요')) back();
  };
  return (
    <section className="panel">
      <Top>
        <div>
          <h2>{r.why}</h2>
          <p>
            {PLACE[r.place]} · {ago(r.at)}
          </p>
        </div>
      </Top>
      <div className="pbody">
        <div className="vs">
          <div>
            <h3>신고당한 손님</h3>
            {r.target ? (
              <button type="button" onClick={() => pickWho(r.target!.id)}>
                <LiveAv who={r.target} size={44} />
                <Named who={r.target} />
              </button>
            ) : (
              <p>모름</p>
            )}
          </div>
          <div>
            <h3>신고한 손님</h3>
            <button type="button" onClick={() => pickWho(r.by.id)}>
              <LiveAv who={r.by} size={44} />
              <Named who={r.by} />
            </button>
          </div>
        </div>
        {said && (
          <div className="fact">
            <h3>신고된 글</h3>
            <p>{lineOf(said)}</p>
          </div>
        )}
        {r.text && (
          <div className="fact">
            <h3>신고한 이유</h3>
            <p>{r.text}</p>
          </div>
        )}
        {r.done ? (
          <p className="under">
            {r.done.by}님이 처리했어요: {r.done.act}
          </p>
        ) : (
          <div className="acts">
            {live && (
              <>
                {live.photo && r.why === '불쾌한 사진' && (
                  <Row i="camera" onClick={() => void end('사진 내림', call('nophoto', { who: live.id }))}>
                    사진 내리기
                  </Row>
                )}
                <Row
                  i="mute"
                  note={live.mute && live.mute > now() ? `이미 대화 금지 중이에요. ${span((live.mute - now()) / 60_000)} 남았어요` : undefined}
                  onClick={() => void end('1시간 대화 금지', call('mute', { who: live.id, min: 60 }))}
                >
                  1시간 대화 금지
                </Row>
              </>
            )}
            {r.target && (
              // 기기 차단 시 닉네임 변경 후 재입장한 세션도 퇴장 처리
              <Row
                i="ban"
                danger
                note={live ? undefined : '이미 나간 손님이에요. 이 휴대폰으로는 오늘 다시 못 들어와요'}
                onClick={async () => {
                  if (await confirm({ title: `${r.target!.nick}님을 ${live ? '내보내고 ' : ''}오늘 차단할까요?`, yes: '차단', danger: true }))
                    void end('오늘 차단', undefined, 12);
                }}
              >
                {live ? '내보내고 오늘 차단' : '오늘 차단'}
              </Row>
            )}
            <Row i="check" onClick={() => void end('문제 없음')}>
              문제 없음
            </Row>
          </div>
        )}
        {!!r.ctx.length && (
          <div className="ctx">
            <h3>그때 대화</h3>
            {r.ctx.map((m) => (
              <p key={m.id} className={m.id === r.msg ? 'hit' : ''}>
                <b>{m.who ? m.who.nick : '직원'}</b>
                {lineOf(m)}
                <time>{clock(m.at)}</time>
              </p>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
