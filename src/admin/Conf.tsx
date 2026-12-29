import { useEffect, useState, type ReactNode } from 'react';
import type { Ban, FullConf, LogRow } from '../../shared/types';
import { canPush, needsHome, pushOn, subscribe } from '../lib/push';
import { bell, setSound, soundOn } from '../lib/sound';
import { clock, save } from '../lib/util';
import { Btn, confirm, oops, Row, Sheet, toast, Toggle } from '../ui/kit';
import { Head } from './bits';
import { a, askOut, call, run } from './state';

const put = (p: Partial<FullConf>) => run(call('conf', p), '저장했어요');

const Box = ({ t, children }: { t: string; children: ReactNode }) => (
  <section className="box">
    <h2>{t}</h2>
    {children}
  </section>
);

/** 단일 선택 항목 */
function Choose({
  k,
  label,
  note,
  list,
}: {
  k: 'idle' | 'ask' | 'recheck' | 'reset' | 'postMin' | 'first';
  label: string;
  note: string;
  list: readonly (readonly [number, string])[];
}) {
  const v = a((s) => s.conf[k]);
  const all = list.some(([n]) => n === v) ? list : [...list, [v, String(v)] as const].sort((x, y) => x[0] - y[0]);
  return (
    <label className="row-btn">
      <span>
        {label}
        <small>{note}</small>
      </span>
      <select className="dd" value={v} onChange={(e) => void put({ [k]: Number(e.target.value) })}>
        {all.map(([n, t]) => (
          <option key={n} value={n}>
            {t}
          </option>
        ))}
      </select>
    </label>
  );
}

function Text({ k, label, max, ph }: { k: 'shop' | 'branch' | 'wifi'; label: string; max: number; ph?: string }) {
  const cur = a((s) => s.conf[k]);
  const [v, setV] = useState<string | null>(null);
  const val = v ?? cur;
  return (
    <form
      className="inline"
      onSubmit={(e) => {
        e.preventDefault();
        void put({ [k]: val.trim() }).then((ok) => ok && setV(null));
      }}
    >
      <label htmlFor={`c-${k}`}>{label}</label>
      <input id={`c-${k}`} value={val} maxLength={max} placeholder={ph} autoComplete="off" onChange={(e) => setV(e.target.value)} />
      <Btn type="submit" tone="ink" disabled={val.trim() === cur || (k === 'shop' && !val.trim())}>
        저장
      </Btn>
    </form>
  );
}

const mins = (n: number) => (n % 60 ? `${n}분` : `${n / 60}시간`);
const hour = (h: number) => (h < 5 ? `새벽 ${h}시` : h < 12 ? `아침 ${h}시` : h === 12 ? '낮 12시' : `오후 ${h - 12}시`);

export function ConfPage() {
  const c = a((s) => s.conf);
  const code = a((s) => s.code);
  const closed = a((s) => s.conf.closedDay === s.day);
  const [view, setView] = useState<'log' | 'ban' | 'pw' | null>(null);
  return (
    <div className="page plain">
      <Head t="설정">
        <span className={closed ? 'staff-status ended' : 'staff-status'}>{closed ? '영업 마감' : '영업 중'}</span>
      </Head>
      <div className="confs">
        <Box t="영업 관리">
          <Toggle
            on={c.entry}
            set={(entry) => void put({ entry })}
            label="오늘의 입장 코드 사용"
            note="QR 사진만으로 밖에서 들어오는 걸 막아요. 코드는 날마다 바뀌어요"
          />
          {c.entry && (
            <p className="bigcode">
              오늘 코드 <b>{code}</b>
            </p>
          )}
          {closed ? (
            <Btn big onClick={() => void run(call('reopen', {}), '다시 입장을 받아요')}>
              입장 다시 받기
            </Btn>
          ) : (
            <Btn
              big
              tone="red"
              onClick={async () => {
                if (
                  await confirm({
                    title: '오늘 영업을 마감할까요?',
                    body: `손님이 모두 퇴장되고 대화와 사진이 전부 지워져요. ${hour(c.reset)}까지는 QR을 찍어도 들어올 수 없어요.`,
                    yes: '마감',
                    danger: true,
                  })
                )
                  void run(call('closeDay', {}), '오늘 영업을 마감했어요');
              }}
            >
              오늘 영업 마감
            </Btn>
          )}
          <p className="under">누르지 않아도 매일 {hour(c.reset)}에 모두 비워지고 새로 시작해요.</p>
        </Box>

        <Box t="테이블 이용">
          <Choose
            k="idle"
            label="'나간 듯'으로 바뀌는 시간"
            note="화면을 끈 채로 이 시간이 지나면 손님 목록에서 숨겨요"
            list={[20, 30, 40, 60, 90].map((n) => [n, mins(n)] as const)}
          />
          <Choose
            k="ask"
            label="이전 손님 응답 시간"
            note="새 손님이 왔는데 앞 손님이 이 시간 안에 답하지 않으면 자리를 바꿔요"
            list={[15, 30, 45, 60, 90].map((n) => [n, `${n}초`] as const)}
          />
          <Choose
            k="recheck"
            label="QR 재인증 주기"
            note="일정 시간마다 QR을 다시 찍어야 채팅할 수 있어요"
            list={[[0, '안 함'], ...[2, 3, 4, 6].map((n) => [n, `${n}시간마다`] as const)]}
          />
          <Choose
            k="reset"
            label="영업일 초기화 시간"
            note="이때 남은 손님과 대화를 모두 비워요"
            list={[6, 7, 8, 9, 10, 12, 15].map((n) => [n, hour(n)] as const)}
          />
        </Box>

        <Box t="채팅">
          <Toggle on={c.filter} set={(filter) => void put({ filter })} label="욕설 가리기" note="욕은 별표로 바꿔서 보여 줘요" />
          <Toggle on={c.phone} set={(phone) => void put({ phone })} label="전체채팅에서 전화번호 가리기" note="1:1 채팅에서는 가리지 않아요" />
          <Words />
          <Choose
            k="first"
            label="답장 전에 보낼 수 있는 메시지"
            note="상대가 답하기 전까지 1:1로 보낼 수 있는 개수예요"
            list={[1, 2, 3, 5, 10].map((n) => [n, `${n}개`] as const)}
          />
          <Choose k="postMin" label="모집글 게시 시간" note="지나면 저절로 내려가요" list={[30, 60, 90, 120, 180].map((n) => [n, mins(n)] as const)} />
        </Box>

        <Box t="매장 정보">
          <Text k="shop" label="매장 이름" max={12} />
          <Text k="branch" label="지점" max={24} />
          <Text k="wifi" label="와이파이 안내" max={60} ph="예) appyeon_5G 비밀번호 12345678" />
          <p className="under">와이파이를 적어 두면 손님의 내 정보 화면에 표시돼요.</p>
        </Box>

        <Device />

        <Box t="직원 · 보안">
          <Row i="list" note="누가 언제 무엇을 했는지" onClick={() => setView('log')}>
            직원 기록
          </Row>
          <Row i="ban" onClick={() => setView('ban')}>
            차단한 손님
          </Row>
          <Row i="lock" note="바꾸면 다른 기기는 모두 로그아웃돼요" onClick={() => setView('pw')}>
            관리자 비밀번호 바꾸기
          </Row>
          <Row
            i="phone"
            onClick={async () => {
              if (
                await confirm({
                  title: '다른 기기를 모두 로그아웃할까요?',
                  body: '그 기기들은 비밀번호를 넣어야 다시 호출을 받아요.',
                  yes: '로그아웃',
                  danger: true,
                })
              )
                void run(call('logout', { all: true }), '다른 기기를 모두 로그아웃했어요');
            }}
          >
            다른 기기 모두 로그아웃
          </Row>
          <Row i="exit" danger onClick={() => void askOut()}>
            로그아웃
          </Row>
        </Box>
      </div>
      {view === 'log' && <Logs close={() => setView(null)} />}
      {view === 'ban' && <Bans close={() => setView(null)} />}
      {view === 'pw' && <Password close={() => setView(null)} />}
    </div>
  );
}

/** 기기별 설정 */
function Device() {
  const [snd, setSnd] = useState(soundOn());
  const [push, setPush] = useState(pushOn('apush'));
  const flip = async (on: boolean) => {
    if (!on) {
      save.set('apush', false);
      setPush(false);
      return run(call('push', { sub: null }));
    }
    const sub = await subscribe(a.get().vapid).catch(oops);
    if (!sub) return void (sub === null && toast('휴대폰 설정에서 알림을 허용해 주세요'));
    if (!(await run(call('push', { sub }), '이제 화면을 꺼도 알려 드려요'))) return;
    save.set('apush', true);
    setPush(true);
  };
  return (
    <Box t="이 기기의 알림">
      <Toggle
        on={snd}
        set={(v) => {
          setSound(v);
          setSnd(v);
          if (v) bell();
        }}
        label="호출 소리"
        note="직원 호출, 신고, 새 손님이 오면 울려요"
      />
      {needsHome() ? (
        <Row i="bell" note="공유 버튼에서 '홈 화면에 추가'를 누르고, 새 아이콘으로 열어 로그인하면 켤 수 있어요">
          화면을 꺼도 알림을 받으려면
        </Row>
      ) : (
        canPush() && (
          <Toggle on={push} set={(v) => void flip(v).catch(oops)} label="화면을 꺼도 알림 받기" note="주머니 속 휴대폰으로도 호출과 신고를 받아요" />
        )
      )}
    </Box>
  );
}

function Words() {
  const cur = a((s) => s.conf.words);
  const [v, setV] = useState('');
  const add = v.trim();
  return (
    <div className="words">
      <form
        className="inline"
        onSubmit={(e) => {
          e.preventDefault();
          if (!add || cur.includes(add)) return setV('');
          void put({ words: [...cur, add] }).then((ok) => ok && setV(''));
        }}
      >
        <label htmlFor="c-word">가릴 단어 추가</label>
        <input id="c-word" value={v} maxLength={20} placeholder="예) 광고 문구" autoComplete="off" onChange={(e) => setV(e.target.value)} />
        <Btn type="submit" tone="ink" disabled={!add}>
          추가
        </Btn>
      </form>
      {!!cur.length && (
        <ul>
          {cur.map((w) => (
            <li key={w}>
              <button type="button" aria-label={`${w} 빼기`} onClick={() => void put({ words: cur.filter((x) => x !== w) })}>
                {w} <b>×</b>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const when = (at: number) => {
  const d = new Date(at);
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours() < 12 ? '오전' : '오후'} ${clock(at)}`;
};

function Logs({ close }: { close: () => void }) {
  const [d, setD] = useState<{ list: LogRow[]; more: boolean }>({ list: [], more: false });
  const more = () => void run(call('logs', { before: d.list.at(-1)?.id }).then((r) => setD((o) => ({ list: [...o.list, ...r.list], more: r.more }))));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(more, []);
  return (
    <Sheet close={close} title="직원 기록" tall>
      <ul className="logs">
        {d.list.map((r) => (
          <li key={r.id}>
            <time>{when(r.at)}</time>
            <b>{r.who}</b>
            <span>
              {r.what}
              {r.note && `: ${r.note}`}
            </span>
          </li>
        ))}
      </ul>
      {d.more && (
        <Btn tone="line" big onClick={more}>
          더 보기
        </Btn>
      )}
    </Sheet>
  );
}

function Bans({ close }: { close: () => void }) {
  const [list, setList] = useState<Ban[] | null>(null);
  const get = () => void run(call('bans', {}).then((r) => setList(r.list)));
  useEffect(get, []);
  return (
    <Sheet close={close} title="차단한 손님">
      {list && !list.length && <p className="none">차단한 손님이 없어요</p>}
      <ul className="logs">
        {list?.map((b) => (
          <li key={b.id} className="ban">
            <b>{b.who}</b>
            <span>
              {when(b.at)}에 {b.by}님이 차단, {b.until ? `${when(b.until)}까지` : '풀 때까지'}
            </span>
            <Btn tone="line" onClick={() => void run(call('unban', { id: b.id }), `${b.who} 차단을 풀었어요`).then(get)}>
              풀기
            </Btn>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}

function Password({ close }: { close: () => void }) {
  const [old, setOld] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Sheet close={close} title="관리자 비밀번호 바꾸기">
      {(shut) => (
        <form
          className="pwform"
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            call('password', { old, pw })
              .then(() => {
                toast('비밀번호를 바꿨어요');
                shut();
              })
              .catch(oops)
              .finally(() => setBusy(false));
          }}
        >
          <label>
            지금 비밀번호
            <input type="password" value={old} autoComplete="current-password" onChange={(e) => setOld(e.target.value)} />
          </label>
          <label>
            새 비밀번호
            <input type="password" value={pw} autoComplete="new-password" minLength={12} onChange={(e) => setPw(e.target.value)} />
            <small>12자 이상</small>
          </label>
          <Btn big tone="ink" type="submit" busy={busy} disabled={!old || pw.length < 12}>
            바꾸기
          </Btn>
        </form>
      )}
    </Sheet>
  );
}
