import { useEffect, useRef, useState } from 'react';
import { makeTitle, MAX, SEEK } from '../../shared/rules';
import type { Post, Want } from '../../shared/types';
import { ago, useTick } from '../lib/util';
import { Pips, Plate } from '../ui/brand';
import { Btn, confirm, oops, Pick, Sheet, Stepper, toast } from '../ui/kit';
import { call, chatWith, countOf, g, myPost, partyOf } from './state';
import { close, open } from './ui';
import { Title } from './Shell';

const WANT: Record<Want, string> = { any: '성별 무관', m: '남자 테이블 찾아요', f: '여자 테이블 찾아요' };
const toneOf = (m: number, f: number) => (m && f ? 'x' : m ? 'm' : 'f');
/** 제목과의 중복 제거 */
const wantOf = (title: string, want: Want) => (title.endsWith(SEEK[want]) ? '' : WANT[want]);

export function Posts() {
  useTick(30_000);
  const mine = g(myPost);
  const list = g((s) => s.posts.filter((p) => p !== myPost(s) && !s.blocks.includes(p.by.id)));
  return (
    <>
      <Title t="테이블 모집" />
      <div className="page posts">
        <div className="hello-post">
          <span>
            <b>함께할 테이블을 찾아요</b>관심 있는 글에 바로 대화를 걸어 보세요.
          </span>
          <img src="/art/cheers.webp" alt="" />
        </div>
        {mine && <Card p={mine} mine />}
        {list.map((p) => (
          <Card key={p.id} p={p} />
        ))}
        {!list.length && (
          <div className="blank">
            <p>{mine ? '다른 테이블 글은 아직 없어요' : '아직 올라온 글이 없어요'}</p>
            {!mine && <small>글을 올리면 다른 테이블에서 대화를 신청할 수 있어요.</small>}
          </div>
        )}
      </div>
      {!mine && (
        <div className="foot">
          <Btn big i="plus" onClick={() => open({ k: 'post' })}>
            모집 글 올리기
          </Btn>
        </div>
      )}
    </>
  );
}

/** 작성자 부재 시 같은 테이블의 접속자에게 전달 */
export function talkTo(p: Post) {
  const s = g.get();
  const list = partyOf(s, p.t).filter((m) => m.dm && !s.blocks.includes(m.id));
  const by = list.find((m) => m.id === p.by.id);
  const who = by?.on ? by : (list.find((m) => m.on) ?? by ?? list[0]);
  if (who) chatWith(who.id);
  else toast('지금은 새 대화를 받지 않는 테이블이에요.');
}

export function Card({ p, mine }: { p: Post; mine?: boolean }) {
  const [busy, setBusy] = useState(false);
  const run = (f: () => Promise<unknown>, done: string) => {
    setBusy(true);
    f()
      .then(() => toast(done), oops)
      .finally(() => setBusy(false));
  };
  return (
    <article className={`card ${mine ? 'mine' : toneOf(p.m, p.f)}`}>
      <header>
        <Plate n={p.t} />
        {mine ? '우리 테이블' : '테이블'}
        <Pips m={p.m} f={p.f} />
        <time>{ago(p.at)}</time>
      </header>
      <h2>{p.title}</h2>
      <footer>
        <span className="want">{wantOf(p.title, p.want)}</span>
        {mine ? (
          <>
            <button type="button" className="mini" disabled={busy} onClick={() => run(() => call('bump', {}), '맨 위로 올렸어요')}>
              끌어올리기
            </button>
            <button type="button" className="mini" onClick={() => open({ k: 'post' })}>
              고치기
            </button>
            <button
              type="button"
              className="mini"
              disabled={busy}
              onClick={async () => {
                if (await confirm({ title: '모집 글을 내릴까요?', yes: '내리기' })) run(() => call('unpost', {}), '글을 내렸어요');
              }}
            >
              내리기
            </button>
          </>
        ) : (
          <button type="button" className="go" onClick={() => talkTo(p)}>
            채팅 걸기
          </button>
        )}
      </footer>
    </article>
  );
}

/** 모집글 작성 및 미리보기 */
export function PostSheet() {
  const s = g.get();
  const old = myPost(s);
  const now = countOf(partyOf(s, s.me.t));
  const [m, setM] = useState(old?.m ?? now.m);
  const [f, setF] = useState(old?.f ?? now.f);
  const [want, setWant] = useState<Want>(old?.want ?? 'any');
  const [own, setOwn] = useState<string | null>(old?.title ?? null);
  const [busy, setBusy] = useState(false);
  const auto = m + f ? makeTitle(m, f, want) : '';
  const title = own ?? auto;
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const t = box.current!;
    t.style.height = '0';
    t.style.height = `${t.scrollHeight}px`;
  }, [title]);

  return (
    <Sheet close={close} title={old ? '모집 글 고치기' : '모집 글 올리기'} tone="blue">
      {(shut) => (
        <form
          className="write"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            call('post', { m, f, want, title: title.trim() })
              .then(() => {
                toast(old ? '글을 고쳤어요' : '모집 글을 올렸어요. 대화 요청이 오면 알려 드릴게요.');
                shut();
              }, oops)
              .finally(() => setBusy(false));
          }}
        >
          <div className={`card ${toneOf(m, f)}`}>
            <header>
              <Plate n={s.me.t} />
              테이블
              <Pips m={m} f={f} />
              {own !== null && own !== auto && (
                <button type="button" className="mini" onClick={() => setOwn(null)}>
                  제목 자동으로
                </button>
              )}
            </header>
            <textarea
              ref={box}
              value={title}
              rows={1}
              maxLength={MAX.title}
              aria-label="제목"
              placeholder="제목을 적어 주세요"
              onChange={(e) => setOwn(e.target.value.replace(/\n/g, ' '))}
            />
            <footer>
              <span className="want">{wantOf(title.trim() || auto, want) || '제목을 눌러 바꿀 수 있어요'}</span>
            </footer>
          </div>
          <h3>우리 인원</h3>
          <div className="pair">
            <Stepper label="남자" n={m} set={setM} max={MAX.party} tone="m" />
            <Stepper label="여자" n={f} set={setF} max={MAX.party} tone="f" />
          </div>
          <h3>찾는 상대</h3>
          <Pick
            label="찾는 상대"
            v={want}
            set={setWant}
            list={[
              ['any', '누구나'],
              ['m', '남자'],
              ['f', '여자'],
            ]}
          />
          <Btn big type="submit" busy={busy} disabled={!title.trim() || !(m + f)}>
            {old ? '고치기' : '올리기'}
          </Btn>
        </form>
      )}
    </Sheet>
  );
}
