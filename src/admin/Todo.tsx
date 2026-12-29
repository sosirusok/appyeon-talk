import { useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import type { AdmRoom, Report } from '../../shared/types';
import { ago, now, useTick } from '../lib/util';
import { Plate } from '../ui/brand';
import { Icon } from '../ui/icons';
import { Head, useWho } from './bits';
import { Hand, PLACE } from './Panel';
import { a, call, calls, finish, hands, isOpen, openReports, openRoom, run } from './state';
import { useStill } from './still';

/** 미처리 요청 목록 */
export function Inbox() {
  useTick(20_000);
  const waits = hands(a((s) => s.handovers.filter(isOpen))).map((h) => `h${h.k}`);
  // 기존 행 위치 유지를 위한 접수 순 정렬
  const rest = a((s) =>
    [...calls(s).map((r) => [r.since ?? r.at, `c${r.id}`] as const), ...openReports(s).map((r) => [r.at, `r${r.id}`] as const)]
      .sort((x, y) => x[0] - y[0])
      .map((x) => x[1]),
  );
  const ids = [...waits, ...rest];
  const { list, on } = useStill(ids);
  return (
    <section className="inbox">
      <h2>대기 중인 요청 {!!ids.length && <b className="cnt">{ids.length}</b>}</h2>
      {!list.length && (
        <div className="calm">
          <Bell size={26} strokeWidth={1.6} />
          <p>대기 중인 요청이 없어요</p>
          <small>직원 호출, 신고, 자리 확인을 알려 드려요.</small>
        </div>
      )}
      <div {...on}>
        {list.map(({ id, gone }) => (
          <div key={id}>
            <Line k={id[0]!} id={id.slice(1)} gone={!!gone} />
          </div>
        ))}
      </div>
    </section>
  );
}

function Line({ k, id, gone }: { k: string; id: string; gone: boolean }) {
  const room = a((s) => (k === 'c' ? s.rooms[id] : undefined));
  const report = a((s) => (k === 'r' ? s.reports.find((r) => r.id === id) : undefined));
  const list = a((s) => (k === 'h' ? s.handovers.filter((h) => isOpen(h) !== gone) : []));
  const h = hands(list).find((x) => x.k === id);
  if (room?.who[0]) return <CallRow r={room} gone={gone} />;
  if (report) return <ReportRow r={report} gone={gone} />;
  return h ? <Hand h={h} gone={gone} /> : null;
}

const LATE = 5 * 60_000;
/** 행별 최근 요청 표시 한도. 초과분은 건수만 표시. */
const LINES = 8;

/** 테이블별 요청과 대기 시간 */
function CallRow({ r: live, gone }: { r: AdmRoom; gone?: boolean }) {
  const on = a((s) => s.sel?.k === 'room' && s.sel.id === live.id);
  const w = useWho(live.who[0]!);
  const [busy, setBusy] = useState(false);
  // 처리 직후 행 높이 유지
  const keep = useRef(live);
  if (!gone) keep.current = live;
  const r = keep.current;
  const since = r.since ?? r.last?.at ?? r.at;
  const late = r.todo && now() - since > LATE;
  const asks = r.todo && r.asks?.length ? r.asks : [!r.last ? '아직 대화가 없어요' : r.last.del ? '(지운 글)' : r.last.b];
  const over = asks.length - LINES;
  const here = a((s) => !live.end && !!s.members[live.from ?? '']);
  const pressed = useRef(0);
  const ended = useRef(0);
  if (!gone) ended.current = 0;
  else ended.current ||= performance.now();
  const press = async () => {
    // 중복 터치와 동시 처리로 인한 취소 방지
    if (busy || performance.now() - pressed.current < 700 || (gone && performance.now() - ended.current < 1000)) return;
    pressed.current = performance.now();
    setBusy(true);
    if (gone) await run(call('done', { r: r.id, undo: r.ask! }), '할 일로 되돌렸어요');
    else await finish(live);
    setBusy(false);
  };
  return (
    <div className={`req ${late ? 'hot' : ''} ${gone ? 'fin' : r.todo ? '' : 'old'} ${on ? 'on' : ''}`}>
      <button type="button" onClick={() => openRoom(r.id)}>
        <Plate n={w.t} size={44} tone={late ? undefined : 'ink'} />
        <span>
          {over > 0 && <b className="etc">앞에 온 요청 {over + 1}개</b>}
          {asks.slice(over > 0 ? over + 1 : 0).map((b, i) => (
            <b key={i}>{b}</b>
          ))}
          <small>
            {gone
              ? here
                ? '다시 누르면 되돌려요'
                : '정리했어요'
              : `${r.last && !r.last.who ? `직원 답장 · ${w.nick}` : w.nick}${r.todo && r.end ? '(먼저 나감)' : ''} · ${ago(since)}`}
          </small>
        </span>
      </button>
      {(r.todo || gone) && (
        <button
          type="button"
          className="ok"
          aria-pressed={!!gone}
          disabled={busy || (gone && !here)}
          data-busy={busy || undefined}
          aria-label={`${w.t}번 테이블 요청 처리 완료`}
          onClick={() => void press()}
        >
          <Icon i="check" />
        </button>
      )}
    </div>
  );
}

function ReportRow({ r, gone }: { r: Report; gone?: boolean }) {
  const on = a((s) => s.sel?.k === 'report' && s.sel.id === r.id);
  return (
    <div className={`req ${gone ? 'hot fin' : r.done ? 'old' : 'hot'} ${on ? 'on' : ''}`}>
      <button type="button" onClick={() => a.set({ sel: { k: 'report', id: r.id } })}>
        <span className="sirenbox">
          <Icon i="siren" />
        </span>
        <span>
          <b>신고: {r.why}</b>
          <small>
            {r.target ? `${r.target.t}테이블(${r.target.nick})` : PLACE[r.place]} · {r.done ? r.done.act : ago(r.at)}
          </small>
        </span>
      </button>
    </div>
  );
}

export function Todo() {
  useTick(20_000);
  const rooms = a((s) =>
    Object.values(s.rooms)
      .filter((r) => !r.todo && r.last)
      .sort((x, y) => y.at - x.at),
  );
  const done = a((s) => s.reports.filter((r) => r.done).sort((x, y) => y.at - x.at));
  return (
    <div className="page">
      <Head t="요청 관리" />
      <div>
        <Inbox />
        {(!!rooms.length || !!done.length) && (
          <section className="inbox past">
            <h2>지난 요청</h2>
            {rooms.map((r) => r.who[0] && <CallRow key={r.id} r={r} />)}
            {done.map((r) => (
              <ReportRow key={r.id} r={r} />
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
