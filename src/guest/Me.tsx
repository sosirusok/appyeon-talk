import { useRef, useState } from 'react';
import { FIX_SEX, MAX } from '../../shared/rules';
import { shrink, upload } from '../lib/photo';
import { canPush, needsHome, pushOn } from '../lib/push';
import { ding, setSound, soundOn } from '../lib/sound';
import { now, save } from '../lib/util';
import { Avatar, randomFace } from '../ui/face';
import { Icon } from '../ui/icons';
import { Btn, confirm, oops, Pick, Row, Sheet, toast, Toggle } from '../ui/kit';
import { toggleBlock } from './People';
import { alertsOn, call, g, mine } from './state';
import { close, LiveAv, open } from './ui';

export function MeSheet() {
  const me = g((s) => s.me);
  const conf = g((s) => s.conf);
  const blocks = g((s) => s.blocks.map((id) => s.members[id]).filter((m) => !!m));
  const [nick, setNick] = useState(me.nick);
  const [busy, setBusy] = useState('');
  const [snd, setSnd] = useState(soundOn());
  const [push, setPush] = useState(pushOn());
  const file = useRef<HTMLInputElement>(null);

  const run = async (k: string, f: () => Promise<unknown>, done?: string) => {
    setBusy(k);
    try {
      await f();
      if (done) toast(done);
    } catch (e) {
      oops(e);
    } finally {
      setBusy('');
    }
  };

  return (
    <Sheet close={close} title="내 정보" tall>
      <div className="mepage">
        <div className="mehead">
          <Avatar who={me} size={96} />
          <div className="edits">
            <Btn tone="line" i="camera" busy={busy === 'photo'} onClick={() => file.current?.click()}>
              사진
            </Btn>
            <Btn
              tone="line"
              i="dice"
              busy={busy === 'face'}
              onClick={() => void run('face', async () => call('profile', me.photo ? { photo: null } : { face: randomFace(me.face) }))}
            >
              {me.photo ? '사진 지우기' : '프로필 바꾸기'}
            </Btn>
          </div>
          <input
            ref={file}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void run('photo', async () => upload(await shrink(f), mine()), '사진을 바꿨어요');
            }}
          />
        </div>
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            void run(
              'nick',
              async () => {
                await call('profile', { nick: nick.trim() });
                save.set('last', { ...save.get<object>('last'), nick: nick.trim() });
              },
              '닉네임을 바꿨어요',
            );
          }}
        >
          <label htmlFor="nick">{me.t}번 테이블 · 닉네임</label>
          <input id="nick" value={nick} maxLength={MAX.nick} autoComplete="off" onChange={(e) => setNick(e.target.value)} />
          <Btn tone="ink" type="submit" busy={busy === 'nick'} disabled={!nick.trim() || nick.trim() === me.nick}>
            바꾸기
          </Btn>
        </form>

        {now() - me.at < FIX_SEX * 60_000 && (
          <div className="fixsex">
            <span>
              성별
              <small>입장 후 {FIX_SEX}분까지 변경할 수 있어요.</small>
            </span>
            <Pick
              label="성별"
              v={me.g}
              set={(k) =>
                k !== me.g &&
                void run('sex', async () => {
                  await call('profile', { g: k });
                  save.set('last', { ...save.get<object>('last'), g: k });
                })
              }
              list={[
                ['m', '남자'],
                ['f', '여자'],
              ]}
            />
          </div>
        )}

        <div className="group">
          <Row i="table" note="테이블 소개와 대화 설정" onClick={() => open({ k: 'table', no: me.t })} end={<Icon i="next" />}>
            우리 테이블
          </Row>
          <Row i="swap">자리를 옮기면 새 자리 QR을 찍어 주세요</Row>
          {conf.wifi && (
            <Row
              i="wifi"
              note={conf.wifi}
              onClick={() =>
                navigator.clipboard?.writeText(conf.wifi).then(
                  () => toast('와이파이 정보를 복사했어요'),
                  () => {},
                )
              }
            >
              매장 와이파이
            </Row>
          )}
        </div>

        <div className="group">
          <Toggle
            on={me.dm}
            set={(dm) => void run('dm', () => call('profile', { dm }))}
            label="1:1 채팅 받기"
            note="끄면 새 대화 요청을 받지 않아요. 기존 대화는 계속할 수 있어요."
          />
          <Toggle
            on={snd}
            set={(v) => {
              setSound(v);
              setSnd(v);
              if (v) ding();
            }}
            label="소리"
          />
          {canPush() && !needsHome() && (
            <Toggle
              on={push}
              set={(v) =>
                void run('push', async () => {
                  if (!v) {
                    save.set('push', false);
                    await call('push', { sub: null });
                    return setPush(false);
                  }
                  setPush(await alertsOn());
                })
              }
              label="화면을 꺼도 알림 받기"
            />
          )}
          {needsHome() && (
            <Row
              i="bell"
              note="아이폰은 홈 화면에 추가하면 켤 수 있어요. 방법을 보여 드려요"
              onClick={() => void run('push', alertsOn)}
              end={<Icon i="next" />}
            >
              화면을 꺼도 알림 받기
            </Row>
          )}
        </div>

        {!!blocks.length && (
          <div className="group">
            <h3>차단한 사람</h3>
            <ul className="people">
              {blocks.map((m) => (
                <li key={m.id}>
                  <span className="who">
                    <LiveAv who={m} size={40} />
                    <span>
                      {m.t}번 · {m.nick}
                    </span>
                  </span>
                  <button type="button" className="go" onClick={() => void toggleBlock(m.id, m.nick, false)}>
                    풀기
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="group">
          <Row
            i="exit"
            danger
            onClick={async () => {
              if (
                !(await confirm({
                  title: '채팅에서 나갈까요?',
                  body: '하던 대화가 모두 끝나요. 테이블 QR을 찍으면 다시 들어올 수 있어요.',
                  yes: '나가기',
                  danger: true,
                }))
              )
                return;
              close();
              call('leave', {}).catch(oops);
            }}
          >
            채팅 나가기
          </Row>
        </div>
        <p className="hint">대화와 사진은 오늘 영업이 끝나면 모두 지워져요. 신고된 대화만 확인용으로 30일 동안 보관해요.</p>
      </div>
    </Sheet>
  );
}
