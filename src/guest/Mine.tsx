import type { Room } from '../../shared/types';
import { clock, useTick } from '../lib/util';
import { Btn } from '../ui/kit';
import { StaffFace } from '../ui/Thread';
import { Title } from './Shell';
import { Faces } from './RoomView';
import { callStaff, g, openRoom, others, titleOf, type RoomS } from './state';

const line = (r: Room, me: string) => {
  const m = r.last;
  if (!m) return '대화를 시작해 보세요';
  if (m.del) return '지운 글이에요';
  const b = m.k === 'cheers' ? '짠!' : m.b;
  return m.who?.id === me ? `나: ${b}` : b;
};

export function Mine() {
  const rooms = g((s) =>
    Object.values(s.rooms)
      .filter((r) => r.k === 'dm')
      .sort((a, b) => b.at - a.at),
  );
  const staff = g((s) => Object.values(s.rooms).find((r) => r.k === 'staff'));
  const me = g((s) => s.me.id);
  return (
    <>
      <Title t="내 대화" />
      <div className="page talks">
        <button type="button" className="talk staff" onClick={callStaff}>
          <StaffFace size={52} />
          <span>
            <b>직원 호출</b>
            <small>{staff?.last ? line(staff, me) : '주문이나 요청 사항을 카운터에 알려 주세요.'}</small>
          </span>
          {staff && <End r={staff} />}
        </button>
        {rooms.map((r) => (
          <Talk key={r.id} r={r} />
        ))}
        {!rooms.length && (
          <div className="blank">
            <img src="/art/hello.webp" width={134} alt="" />
            <p>아직 대화가 없어요</p>
            <small>프로필을 누르면 대화를 시작할 수 있어요.</small>
            <Btn tone="white" onClick={() => g.set({ tab: 'table' })}>
              테이블 둘러보기
            </Btn>
          </div>
        )}
      </div>
    </>
  );
}

function Talk({ r }: { r: RoomS }) {
  const me = g((s) => s.me.id);
  const title = g((s) => titleOf(s, r));
  const list = g((s) => others(s, r));
  const fresh = !r.open && r.from !== me && !r.end;
  return (
    <button type="button" className={`talk ${r.end ? 'over' : ''}`} onClick={() => openRoom(r.id)}>
      <Faces list={list} size={52} />
      <span>
        <b>{title}</b>
        <small>
          {fresh && <em>새로 온 대화</em>}
          {r.end ? (r.end === 'gone' ? '상대 테이블이 자리를 떠났어요' : '상대가 대화를 나갔어요') : line(r, me)}
        </small>
      </span>
      <End r={r} />
    </button>
  );
}

function End({ r }: { r: RoomS }) {
  useTick(60_000);
  return (
    <span className="when">
      <time>{clock(r.last?.at ?? r.at)}</time>
      {r.unread > 0 && <b className="cnt">{r.unread > 99 ? '99+' : r.unread}</b>}
    </span>
  );
}
