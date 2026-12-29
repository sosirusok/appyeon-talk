import { useCallback, useMemo, useRef, useState } from 'react';
import { MAX } from '../../shared/rules';
import type { Msg } from '../../shared/types';
import { now } from '../lib/util';
import { Composer } from '../ui/Composer';
import { Btn, Pick, Row, Sheet, toast } from '../ui/kit';
import { arrange, Bubble, CheersLine, EnterLine, Scroller, type Item, type Line } from '../ui/Thread';
import { Head, LiveAv, LiveName, pickMsg, pickWho } from './bits';
import { a, call, load, run, say } from './state';

const EMPTY: Line[] = [];
const keyOf = (it: Item) => (it.t === 'cheers' ? `c${it.list[0]!.id}` : (it.m.cid ?? it.m.id));

export function Chat() {
  const log = a((s) => s.logs.lobby);
  const staff = a((s) => s.staff);
  const freeze = a((s) => s.conf.freeze);
  const slow = a((s) => s.conf.slow);
  const born = useRef(now()).current;
  const list = log?.list ?? EMPTY;
  const items = useMemo(() => arrange(list), [list]);
  const last = list.at(-1);
  const render = useCallback(
    (it: Item) => {
      if (it.t === 'cheers')
        return <CheersLine key={keyOf(it)} list={it.list} big={it.big} name={(m) => (m.who ? `${m.who.t}테이블(${m.who.nick})` : '직원')} />;
      if (it.t === 'note') return <EnterLine key={keyOf(it)} t={it.m.who?.t ?? 0} />;
      return (
        <Bubble
          key={keyOf(it)}
          m={it.m}
          head={it.head}
          tail={it.tail}
          mine={!it.m.who && it.m.staff === staff}
          named
          pop={it.m.at > born}
          Av={LiveAv}
          Name={LiveName}
          who={pickWho}
          hold={pickMsg}
          tap
        />
      );
    },
    [staff, born],
  );
  return (
    <div className="chat">
      <Head t="전체 채팅">
        <button type="button" className="event-link" onClick={() => a.set({ tab: 'events', eventMode: 'notice', sel: null })}>
          팝업 공지
        </button>
      </Head>
      <Notice />
      <div className="modes">
        <h2>손님 글쓰기</h2>
        <Pick
          label="손님 글쓰기"
          v={freeze ? 'staff' : slow ? 'slow' : 'all'}
          set={(v) =>
            void run(
              call('conf', { freeze: v === 'staff', slow: v === 'slow' ? 10 : 0 }),
              v === 'staff' ? '이제 직원만 쓸 수 있어요' : v === 'slow' ? '한 사람이 10초에 한 번만 써요' : '모두 쓸 수 있어요',
            )
          }
          list={[
            ['all', '모두 쓰기'],
            ['slow', '10초에 한 번'],
            ['staff', '직원만'],
          ]}
        />
      </div>
      <Scroller
        items={items}
        render={render}
        last={last}
        mineLast={!!last && !last.who && last.staff === staff}
        older={log?.more ? () => void load('lobby', 'older') : undefined}
      />
      <Composer keep="a:lobby" ph="직원으로 전체에 보내기" send={(b) => void say('lobby', b)} />
    </div>
  );
}

export function Notice() {
  const cur = a((s) => s.conf.notice);
  const [v, setV] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const text = v ?? cur;
  const put = (b: string) => {
    setBusy(true);
    void run(call('notice', { b }), b ? '전광판에 띄웠어요' : '전광판 공지를 내렸어요').then((ok) => {
      setBusy(false);
      if (ok) setV(null);
    });
  };
  return (
    <form
      className="noticebar"
      onSubmit={(e) => {
        e.preventDefault();
        put(text.trim());
      }}
    >
      <label htmlFor="notice">전광판 공지</label>
      <input
        id="notice"
        value={text}
        maxLength={MAX.notice}
        placeholder="예) 10시부터 생맥주 이벤트"
        autoComplete="off"
        onChange={(e) => setV(e.target.value)}
      />
      {cur && text === cur ? (
        <Btn tone="white" type="button" busy={busy} onClick={() => put('')}>
          내리기
        </Btn>
      ) : (
        <Btn type="submit" busy={busy} disabled={text.trim() === cur}>
          띄우기
        </Btn>
      )}
    </form>
  );
}

export function MsgSheet() {
  const m = a((s) => s.msg);
  if (!m) return null;
  return <Box m={m} />;
}
function Box({ m }: { m: Msg }) {
  const live = a((s) => (m.who ? s.members[m.who.id] : undefined));
  const close = () => a.set({ msg: null });
  const act = async (p: Promise<unknown>, done: string) => {
    if (await run(p, done)) close();
  };
  return (
    <Sheet close={close} label="메시지 관리">
      <div className="quo">
        <b>{m.who ? `${m.who.t}테이블(${m.who.nick})` : `직원(${m.staff})`}</b> {m.b}
      </div>
      <Row i="trash" danger note="모든 손님 화면에서 사라져요" onClick={() => void act(call('hide', { id: m.id }), '글을 가렸어요')}>
        이 글 가리기
      </Row>
      {live && (
        <>
          <Row
            i="mute"
            onClick={() =>
              void act(
                call('hide', { id: m.id }).then(() => call('mute', { who: live.id, min: 10 })),
                `${live.nick}님 대화를 10분 막았어요`,
              )
            }
          >
            가리고 10분 대화 금지
          </Row>
          <Row i="user" onClick={() => a.set({ msg: null, who: live.id })}>
            {live.nick}님 보기
          </Row>
        </>
      )}
      <Row
        i="copy"
        onClick={() => {
          close();
          navigator.clipboard?.writeText(m.b).then(
            () => toast('복사했어요'),
            () => {},
          );
        }}
      >
        복사
      </Row>
    </Sheet>
  );
}
