import { useEffect, useState, type CSSProperties } from 'react';
import { TABLES, two } from '../../shared/rules';
import type { DayStats } from '../../shared/types';
import { Btn } from '../ui/kit';
import { Head } from './bits';
import { download } from './card';
import { a, call, run } from './state';

interface Bar {
  k: string;
  /** 축 레이블 */
  x: string;
  /** 선택 시 표시할 이름 */
  name: string;
  v: number;
}
const n0 = (n: number) => n.toLocaleString('ko-KR');

/** 눈금 간격에 맞춰 축 최댓값 올림 */
function ceil(max: number): number {
  for (let p = 1; ; p *= 10) for (const s of [2, 4, 6, 10]) if (max <= s * p) return s * p;
}

function Columns({ list, unit, label }: { list: Bar[]; unit: string; label: string }) {
  const [at, setAt] = useState<number | null>(null);
  const top = ceil(Math.max(...list.map((d) => d.v)));
  const peak = list.reduce((m, d, i) => (d.v > list[m]!.v ? i : m), 0);
  const show = at !== null && at < list.length ? at : peak;
  const gap = Math.ceil(list.length / 12);
  return (
    <div className="cols" role="group" aria-label={label} style={{ '--n': list.length } as CSSProperties}>
      <div className="plot" onPointerLeave={() => setAt(null)}>
        {[top, top / 2].map((t) => (
          <span key={t} className="tick" style={{ bottom: `${(t / top) * 100}%` }}>
            <b>{n0(t)}</b>
          </span>
        ))}
        {list.map((d, i) => (
          <button
            key={d.k}
            type="button"
            className={show === i ? 'on' : ''}
            aria-label={`${d.name} ${n0(d.v)}${unit}`}
            onPointerEnter={() => setAt(i)}
            onFocus={() => setAt(i)}
            onBlur={() => setAt(null)}
            onClick={() => setAt(i)}
          >
            <i style={{ height: `${(d.v / top) * 100}%` }} />
          </button>
        ))}
        <output style={{ left: `clamp(32px, ${((show + 0.5) / list.length) * 100}%, 100% - 42px)`, bottom: `${(list[show]!.v / top) * 100}%` }}>
          <b>{n0(list[show]!.v)}</b>
          {unit}
          {at !== null && <small>{list[show]!.name}</small>}
        </output>
      </div>
      <div className="xs" aria-hidden="true">
        {list.map((d, i) => (
          <span key={d.k}>{i % gap === 0 ? d.x : ''}</span>
        ))}
      </div>
    </div>
  );
}

const DAY = ['일', '월', '화', '수', '목', '금', '토'];
const dayOf = (iso: string) => {
  const d = new Date(`${iso}T12:00:00`);
  return { short: `${d.getMonth() + 1}/${d.getDate()}`, long: `${d.getMonth() + 1}월 ${d.getDate()}일 (${DAY[d.getDay()]})` };
};
const chats = (d: DayStats) => d.lobby + d.dmMsgs;

export function Stats() {
  const [data, setData] = useState<{ today: DayStats; days: DayStats[] } | null>(null);
  const [day, setDay] = useState('');
  const reset = a((s) => s.conf.reset);
  useEffect(() => {
    const get = () => void run(call('stats', {}).then(setData));
    get();
    const t = setInterval(get, 60_000);
    return () => clearInterval(t);
  }, []);
  if (!data)
    return (
      <div className="page plain">
        <Head t="이용 통계" />
      </div>
    );
  const all = [data.today, ...data.days];
  const d = all.find((x) => x.day === day) ?? data.today;
  const before = all[all.indexOf(d) + 1];

  // 영업일 기준 정렬 후 양 끝의 빈 시간대 제외
  const hours = Array.from({ length: 24 }, (_, i) => (reset + i) % 24);
  const has = hours.map((h) => (d.hours[h] ?? 0) > 0 || h >= 19 || h <= 2);
  const shown = hours.slice(has.indexOf(true), has.lastIndexOf(true) + 1);
  const busy = shown.map((h): Bar => ({ k: String(h), x: String(h), name: `${h}시부터 ${(h + 1) % 24}시`, v: d.hours[h] ?? 0 }));

  const recent = [...all].slice(0, 14).reverse();
  const turns = Array.from({ length: TABLES }, (_, i) => all.reduce((s, x) => s + (x.byTable[i + 1] ?? 0), 0));
  const most = Math.max(...turns);
  const people = d.men + d.women;

  return (
    <div className="page plain">
      <Head t="이용 통계">
        <select className="dd" aria-label="날짜" value={d.day} onChange={(e) => setDay(e.target.value)}>
          {all.map((x, i) => (
            <option key={x.day} value={x.day}>
              {i === 0 ? '오늘 ' : ''}
              {dayOf(x.day).long}
            </option>
          ))}
        </select>
      </Head>
      <div className="stats">
        <section className="lead">
          <p>
            <b className="guest-total">{n0(d.guests)}</b>명이 <b>{n0(d.parties)}팀</b>으로 왔어요
          </p>
          {before && (
            <small>
              {dayOf(before.day).long}에는 {n0(before.guests)}명
            </small>
          )}
          {people > 0 && (
            <div className="split" role="img" aria-label={`남자 ${d.men}명, 여자 ${d.women}명`}>
              <div>
                {d.men > 0 && <i className="m" style={{ flex: d.men }} />}
                {d.women > 0 && <i className="f" style={{ flex: d.women }} />}
              </div>
              <p>
                <span>
                  <u className="m" />
                  남자 {d.men}명
                </span>
                <span>
                  <u className="f" />
                  여자 {d.women}명
                </span>
              </p>
            </div>
          )}
        </section>
        <dl className="kpi">
          {(
            [
              ['전체채팅', d.lobby],
              ['1:1 채팅방', d.dms],
              ['1:1 메시지', d.dmMsgs],
              ['짠', d.cheers],
              ['모집글', d.posts],
              ['직원 호출', d.calls],
            ] as const
          ).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{n0(v)}</dd>
            </div>
          ))}
        </dl>
        <section>
          <h2>시간대별 대화</h2>
          {chats(d) ? <Columns list={busy} unit="개" label="시간대별 메시지 수" /> : <p className="none">아직 오간 대화가 없어요</p>}
        </section>
        {recent.length > 1 && (
          <section>
            <h2>날짜별 손님</h2>
            <Columns
              list={recent.map((x) => ({ k: x.day, x: dayOf(x.day).short, name: dayOf(x.day).long, v: x.guests }))}
              unit="명"
              label="날짜별 손님 수"
            />
          </section>
        )}
        <section className="turns">
          <h2>테이블별 이용 팀 수</h2>
          <p className="sub">{all.length > 1 ? `최근 ${all.length}일 기준이에요.` : '오늘 기준이에요.'} 밝을수록 많이 이용한 자리예요.</p>
          <div className="heat">
            {turns.map((v, i) => (
              <div key={i} data-s={most ? Math.ceil((v / most) * 5) : 0}>
                <small>{two(i + 1)}</small>
                <b>{v}</b>
              </div>
            ))}
          </div>
        </section>
        <section className="daily">
          <h2>날짜별 기록</h2>
          <div className="scrollx" tabIndex={0} role="group" aria-label="날짜별 기록 표">
            <table>
              <thead>
                <tr>
                  <th>날짜</th>
                  <th>팀</th>
                  <th>손님</th>
                  <th>남</th>
                  <th>여</th>
                  <th>전체채팅</th>
                  <th>1:1 채팅방</th>
                  <th>1:1 메시지</th>
                  <th>짠</th>
                  <th>모집글</th>
                  <th>호출</th>
                </tr>
              </thead>
              <tbody>
                {all.map((x) => (
                  <tr key={x.day}>
                    <th>{dayOf(x.day).long}</th>
                    {[x.parties, x.guests, x.men, x.women, x.lobby, x.dms, x.dmMsgs, x.cheers, x.posts, x.calls].map((v, i) => (
                      <td key={i}>{n0(v)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Btn tone="line" i="save" onClick={() => csv(all)}>
            CSV로 저장
          </Btn>
        </section>
      </div>
    </div>
  );
}

function csv(all: DayStats[]) {
  const head = ['날짜', '팀', '손님', '남', '여', '전체채팅', '1:1 채팅방', '1:1 메시지', '짠', '모집글', '직원 호출'];
  const rows = all.map((x) => [x.day, x.parties, x.guests, x.men, x.women, x.lobby, x.dms, x.dmMsgs, x.cheers, x.posts, x.calls]);
  // Excel 한글 호환용 UTF-8 BOM
  download('테이블톡_통계.csv', `\ufeff${[head, ...rows].map((r) => r.join(',')).join('\r\n')}`, 'text/csv');
}
