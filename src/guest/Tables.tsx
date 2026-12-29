import { openGames } from './Games';
import { GameArt } from '../ui/GameArt';
import { useEffect, useRef, useState } from 'react';
import { MAX, TABLES, two } from '../../shared/rules';
import { now, span, useTick } from '../lib/util';
import { Pips, Plate } from '../ui/brand';
import { Icon } from '../ui/icons';
import { Btn, oops, Sheet, toast, Toggle } from '../ui/kit';
import { Card } from './Posts';
import { call, chatWith, countOf, g, partyOf } from './state';
import { Title } from './Shell';
import { close, LiveAv, open, openWho } from './ui';

const ALL = Array.from({ length: TABLES }, (_, i) => i + 1);

export function Tables() {
  const [mine, count, occupied] = g((s) => [s.me.t, partyOf(s, s.me.t).length, Object.keys(s.tables).length]);
  return (
    <>
      <Title t="테이블" />
      <div className="page tables">
        <button className="table-game" type="button" onClick={() => openGames()}>
          <GameArt kind="dice" size={58} />
          <span>
            <strong>우리 테이블 게임</strong>
            <small>
              {mine}번 테이블 · {count}명
            </small>
          </span>
          <Icon i="next" />
        </button>
        <h2>
          이용 중인 테이블{' '}
          <span>
            {occupied} / {TABLES}
          </span>
        </h2>
        <div className="grid">
          {ALL.map((no) => (
            <Cell key={no} no={no} />
          ))}
        </div>
        <div className="legend">
          <span>
            <u className="m" />
            남자
          </span>
          <span>
            <u className="f" />
            여자
          </span>
          <span>
            <Icon i="post" />
            모집 중
          </span>
          <span>
            <i className="q">
              <Icon i="mute" />
            </i>
            우리끼리
          </span>
        </div>
      </div>
    </>
  );
}

function Cell({ no }: { no: number }) {
  const [m, f] = g((s) => {
    const c = countOf(partyOf(s, no));
    return [c.m, c.f];
  });
  const open_ = g((s) => !!s.tables[no]);
  const quiet = g((s) => !!s.tables[no]?.quiet);
  const post = g((s) => s.posts.some((p) => p.t === no));
  const mine = g((s) => s.me.t === no);
  const was = useRef(open_);
  const [flip, setFlip] = useState(0);
  // 새 손님이 앉으면 번호판이 뒤집힌다
  useEffect(() => {
    if (open_ && !was.current) setFlip((n) => n + 1);
    was.current = open_;
  }, [open_]);
  if (!open_)
    return (
      <span className="tb off" aria-hidden="true">
        <b className="g">{two(no)}</b>
        <span className="pips" />
      </span>
    );
  return (
    <button
      key={flip}
      type="button"
      className={`tb ${mine ? 'mine' : ''} ${quiet ? 'quiet' : ''} ${flip ? 'flip' : ''}`}
      aria-label={`${no}번 테이블, 남자 ${m}명 여자 ${f}명${post ? ', 모집 중' : ''}${quiet ? ', 우리끼리' : ''}`}
      onClick={() => open({ k: 'table', no })}
    >
      <b className="g">{two(no)}</b>
      <Pips m={m} f={f} />
      {post ? <Icon i="post" className="fl" /> : quiet && <Icon i="mute" className="fl q" />}
    </button>
  );
}

export function TableSheet({ no }: { no: number }) {
  useTick(30_000);
  const t = g((s) => s.tables[no]);
  const party = g((s) => partyOf(s, no));
  const post = g((s) => s.posts.find((p) => p.t === no));
  const me = g((s) => s.me);
  const mine = me.t === no;
  return (
    <Sheet close={close} label={mine ? '우리 테이블' : `${no}번 테이블`}>
      <div className="tsheet">
        <div className="tt">
          <Plate n={no} size={64} tone={mine ? 'lemon' : 'ink'} />
          <div>
            <h2>{mine ? '우리 테이블' : `${no}번 테이블`}</h2>
            <p>{t ? `${span((now() - t.at) / 60_000)}째 함께하는 중` : '지금은 비어 있어요'}</p>
          </div>
        </div>
        {!mine && t?.line && <blockquote>{t.line}</blockquote>}
        {!mine && t?.quiet && <p className="hint">지금은 일행끼리만 대화하고 있어요.</p>}
        <ul className="people">
          {party.map((m) => (
            <li key={m.id}>
              <button type="button" className="who" onClick={() => openWho(m.id)}>
                <LiveAv who={m} size={46} />
                <span>
                  {m.nick}
                  {m.id === me.id && <small>나</small>}
                  {!m.on && <small>잠깐 자리 비움</small>}
                </span>
              </button>
              {!mine && (
                <button
                  type="button"
                  className="go"
                  disabled={!m.dm || t?.quiet}
                  onClick={() => {
                    close();
                    chatWith(m.id);
                  }}
                >
                  {m.dm && !t?.quiet ? '채팅' : '대화 꺼짐'}
                </button>
              )}
            </li>
          ))}
        </ul>
        {!mine && post && <Card p={post} />}
        {mine && t && (
          <Btn
            big
            i="dice"
            onClick={() => {
              close();
              openGames();
            }}
          >
            우리 테이블 게임
          </Btn>
        )}
        {mine && t && <Ours line={t.line} quiet={t.quiet} />}
      </div>
    </Sheet>
  );
}

function Ours({ line, quiet }: { line: string; quiet: boolean }) {
  const [v, setV] = useState(line);
  const [busy, setBusy] = useState(false);
  return (
    <div className="ours">
      <form
        className="inline"
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          call('table', { line: v })
            .then(() => toast(v.trim() ? '한마디를 올렸어요' : '한마디를 지웠어요'), oops)
            .finally(() => setBusy(false));
        }}
      >
        <label htmlFor="line">테이블 소개</label>
        <input id="line" value={v} maxLength={MAX.line} placeholder="예) 생일 파티 중" onChange={(e) => setV(e.target.value)} />
        <Btn tone="ink" type="submit" busy={busy} disabled={v.trim() === line}>
          올리기
        </Btn>
      </form>
      <Toggle
        on={quiet}
        set={(q) => void call('table', { quiet: q }).catch(oops)}
        label="일행끼리만 대화하기"
        note="다른 테이블의 새 대화 요청을 받지 않아요."
      />
    </div>
  );
}
