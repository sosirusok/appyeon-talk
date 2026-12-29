import { useState } from 'react';
import { WHY } from '../../shared/rules';
import type { Msg } from '../../shared/types';
import { Icon } from '../ui/icons';
import { Avatar } from '../ui/face';
import { Btn, confirm, oops, Row, Sheet, toast } from '../ui/kit';
import { MeSheet } from './Me';
import { PostSheet } from './Posts';
import { call, chatWith, g, partyOf, say } from './state';
import { TableSheet } from './Tables';
import { close, LiveAv, open, openWho, presence, ui, type Target } from './ui';

export function Sheets() {
  const s = ui((u) => u.sheet);
  if (!s) return null;
  switch (s.k) {
    case 'who':
      return <WhoSheet key={s.id} id={s.id} />;
    case 'table':
      return <TableSheet key={s.no} no={s.no} />;
    case 'msg':
      return <MsgSheet r={s.r} m={s.m} />;
    case 'post':
      return <PostSheet />;
    case 'me':
      return <MeSheet />;
    case 'invite':
      return <InviteSheet r={s.r} />;
    case 'report':
      return <ReportSheet on={s.on} />;
  }
}

export async function toggleBlock(id: string, name: string, on: boolean) {
  if (
    on &&
    !(await confirm({
      title: `${name}님을 차단할까요?`,
      body: '새 대화를 주고받을 수 없고 전체 채팅에서도 이분의 글이 숨겨져요. 상대에게 알림은 가지 않아요.',
      yes: '차단',
      danger: true,
    }))
  )
    return;
  try {
    g.set(await call('block', { who: id, on }));
    toast(on ? '차단했어요' : '차단을 풀었어요');
  } catch (e) {
    oops(e);
  }
}

async function dropMate(id: string, nick: string) {
  if (
    !(await confirm({
      title: `${nick}님은 일행이 아닌가요?`,
      body: '접속 중이면 직원이 확인하고, 자리를 비운 상태면 일행에서 바로 제외돼요.',
      yes: '일행 아니에요',
      danger: true,
    }))
  )
    return;
  try {
    const { out } = await call('drop', { who: id });
    close();
    toast(out ? '일행에서 뺐어요' : '직원에게 확인을 요청했어요');
  } catch (e) {
    oops(e);
  }
}

/** 얼굴을 누르면 뜨는 프로필 */
function WhoSheet({ id }: { id: string }) {
  const w = g((s) => s.members[id]);
  const me = g((s) => s.me);
  const table = g((s) => (w ? s.tables[w.t] : undefined));
  const blocked = g((s) => s.blocks.includes(id));
  const had = g((s) =>
    Object.values(s.rooms).some((r) => r.k === 'dm' && !r.end && r.who.length === 2 && r.who.some((x) => x.id === id)),
  );
  if (!w)
    return (
      <Sheet close={close} label="손님 정보">
        <div className="blank ink">
          <p>방금 자리를 떠난 손님이에요</p>
        </div>
      </Sheet>
    );
  const mate = w.t === me.t;
  const closed = !had && (!w.dm || table?.quiet);
  return (
    <Sheet close={close} label={`${w.t}번 · ${w.nick}`}>
      <div className="profile">
        <Avatar who={w} size={124} />
        <h2>
          {w.t}번 · {w.nick}
        </h2>
        <p>{presence(w.on)}</p>
        {mate ? (
          <p className="hint">우리 테이블 일행이에요</p>
        ) : blocked ? (
          <Btn tone="ink" big onClick={() => void toggleBlock(id, w.nick, false)}>
            차단 풀기
          </Btn>
        ) : (
          <>
            <Btn
              big
              tone="ink"
              i="dm"
              disabled={!!closed}
              onClick={() => {
                close();
                chatWith(id);
              }}
            >
              {closed ? '지금은 대화를 받을 수 없어요' : had ? '이어서 대화하기' : '1:1 채팅하기'}
            </Btn>
            <Btn
              big
              tone="line"
              disabled={!!closed}
              onClick={() => {
                close();
                chatWith(id);
                const s = g.get();
                say(s.room ?? `to:${id}`, '', { k: 'cheers' });
              }}
            >
              건배 인사 보내기
            </Btn>
          </>
        )}
        <div className="minor">
          <button type="button" onClick={() => open({ k: 'table', no: w.t })}>
            {w.t}번 테이블 보기
          </button>
          {mate && (
            <button type="button" onClick={() => void dropMate(id, w.nick)}>
              일행이 아니에요
            </button>
          )}
          {!mate && !blocked && (
            <button type="button" onClick={() => void toggleBlock(id, w.nick, true)}>
              차단
            </button>
          )}
          {!mate && (
            <button type="button" onClick={() => open({ k: 'report', on: { who: id, name: `${w.t}번 · ${w.nick}` } })}>
              신고
            </button>
          )}
        </div>
      </div>
    </Sheet>
  );
}

/** 글을 길게 누르면 뜨는 메뉴 */
function MsgSheet({ r, m }: { r: string; m: Msg }) {
  const me = g((s) => s.me);
  const mine = m.who?.id === me.id;
  const other = m.who && !mine && m.who.t !== me.t;
  const locked = g((s) => r !== 'lobby' && !!s.rooms[r]?.end);
  return (
    <Sheet close={close} label="메시지 메뉴">
      <div className="quoted">{m.b}</div>
      {!locked && (
        <Row
          i="reply"
          onClick={() => {
            close();
            ui.set((u) => ({ reply: { ...u.reply, [r]: m } }));
          }}
        >
          답장
        </Row>
      )}
      <Row
        i="copy"
        onClick={() => {
          close();
          navigator.clipboard?.writeText(m.b).then(
            () => toast('복사했어요'),
            () => toast('복사하지 못했어요'),
          );
        }}
      >
        복사
      </Row>
      {other && r === 'lobby' && (
        <Row i="dm" onClick={() => openWho(m.who!.id)}>
          {m.who!.nick}님에게 1:1 채팅
        </Row>
      )}
      {m.who && !mine && (
        <Row
          i="siren"
          onClick={() => open({ k: 'report', on: { who: m.who!.id, msg: m.id, r, name: `${m.who!.t}번 · ${m.who!.nick}` } })}
        >
          신고하기
        </Row>
      )}
      {mine && (
        <Row
          i="trash"
          danger
          note="모두에게서 지워져요"
          onClick={() => {
            close();
            call('unsay', { id: m.id }).catch(oops);
          }}
        >
          지우기
        </Row>
      )}
    </Sheet>
  );
}

function InviteSheet({ r }: { r: string }) {
  const list = g((s) => partyOf(s, s.me.t).filter((m) => !s.rooms[r]?.who.some((w) => w.id === m.id)));
  return (
    <Sheet close={close} title="누구를 부를까요?">
      {(shut) => (
        <ul className="people">
          {list.map((m) => (
            <li key={m.id}>
              <span className="who">
                <LiveAv who={m} size={46} />
                <span>{m.nick}</span>
              </span>
              <button
                type="button"
                className="go"
                onClick={() => {
                  shut();
                  call('invite', { r, who: m.id }).catch(oops);
                }}
              >
                부르기
              </button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

function ReportSheet({ on }: { on: Target }) {
  const [why, setWhy] = useState<(typeof WHY)[number] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const { name, ...rest } = on;
  return (
    <Sheet close={close} title="직원에게 신고">
      {(shut) => (
        <form
          className="report"
          onSubmit={(e) => {
            e.preventDefault();
            if (!why) return;
            setBusy(true);
            call('report', { ...rest, why, text })
              .then(() => {
                shut();
                const canBlock = on.who && !g.get().blocks.includes(on.who);
                toast(
                  '직원에게 바로 전달했어요',
                  canBlock ? { act: { label: '차단도 하기', run: () => void toggleBlock(on.who!, name, true) } } : {},
                );
              }, oops)
              .finally(() => setBusy(false));
          }}
        >
          <p className="hint">
            {name}
            {on.msg || on.r
              ? '님과 나눈 최근 대화가 함께 전달돼요. 누가 신고했는지 상대는 몰라요.'
              : '님에 대해 알려 주세요. 누가 신고했는지 상대는 몰라요.'}
          </p>
          <div className="whys" role="radiogroup" aria-label="이유">
            {WHY.map((w) => (
              <button key={w} type="button" role="radio" aria-checked={why === w} onClick={() => setWhy(w)}>
                {why === w && <Icon i="check" />}
                {w}
              </button>
            ))}
          </div>
          <textarea
            value={text}
            maxLength={200}
            rows={2}
            placeholder="더 알려 줄 내용이 있으면 적어 주세요"
            aria-label="자세한 내용"
            onChange={(e) => setText(e.target.value)}
          />
          <Btn big tone="red" type="submit" disabled={!why} busy={busy}>
            신고하기
          </Btn>
        </form>
      )}
    </Sheet>
  );
}
