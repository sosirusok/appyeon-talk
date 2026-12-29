import type { DayStats } from '../shared/types.js';
import { bizDay, conf, dayConf, db, keys, tx, type Ev, type Tx } from './db.js';
import { advanceGames } from './games.js';
import { closeSession, lapse, showMembers, showTable } from './party.js';

/** 접속 상태 및 만료 항목 정리. 강제 실행 외에는 서버 전체에서 10초에 한 번 실행한다. */
export async function sweep(force = false) {
  const [due] = await db()`
    update tt.jobs set at = now() where id = 'sweep' and (${force}::boolean or at < now() - interval '10 seconds') returning id`;
  if (!due) return;
  await advanceGames();
  const c = await conf();
  await tx(async (t, ev) => {
    // 신호 만료 시 오프라인 처리
    const off = await t<{ id: string }[]>`
      with o as (select id from tt.members where live and left_at is null and seen_at < now() - interval '55 seconds' order by id for update)
      update tt.members m set live = false, vis = false from o where m.id = o.id returning m.id`;
    // 장기 미접속자는 세션을 유지한 채 목록에서 제외
    const nap = await t<{ id: string; sid: string }[]>`
      update tt.members set hidden = true
      where left_at is null and not hidden and not live and seen_at < now() - make_interval(mins => ${c.idle}) returning id, sid`;
    const napping = nap.map((r) => r.id);
    await showMembers(t, ev, [...new Set([...off.map((r) => r.id), ...napping])]);
    if (napping.length) {
      ev.push({ to: ['all'], k: 'gone', d: { ids: napping } });
      const empty = await t<{ id: string; no: number }[]>`
        select s.id, s.no from tt.sessions s where s.closed_at is null and s.id = any(${nap.map((r) => r.sid)}::uuid[])
          and not exists (select 1 from tt.members m where m.sid = s.id and m.left_at is null and not m.hidden)`;
      for (const s of empty) {
        await showTable(t, ev, s.no);
        for (const p of await t<{ id: string }[]>`delete from tt.posts where sid = ${s.id} returning id`)
          ev.push({ to: ['all'], k: 'unpost', d: { id: p.id } });
      }
    }
    // 전원이 3시간 이상 미접속 상태로 숨겨진 테이블 종료
    const dead = await t<{ id: string }[]>`
      select s.id from tt.sessions s where s.closed_at is null and not exists (
        select 1 from tt.members m where m.sid = s.id and m.left_at is null
          and (not m.hidden or m.seen_at > now() - interval '3 hours'))`;
    for (const s of dead) await closeSession(t, ev, s.id, 'idle', 'auto');

    for (const p of await t<{ id: string }[]>`delete from tt.posts where until < now() returning id`)
      ev.push({ to: ['all'], k: 'unpost', d: { id: p.id } });

    await lapse(t, ev);

    await t`delete from tt.events where at < now() - interval '15 minutes'`;
    await t`delete from tt.limits where reset_at < now() - interval '1 minute'`;
  });
  await rollover();
}

/** 영업일이 바뀌면 지난 대화와 사진을 지우고 통계만 남긴다 */
export async function rollover() {
  const { conf: c, secret } = await keys();
  const today = bizDay(c.reset);
  // 전체 서버에서 영업일별 한 번만 직원용 날짜와 입장 코드 갱신
  const [turn] = await db()`update tt.jobs set at = ${today}::date where id = 'day' and at::date <> ${today}::date returning id`;
  if (turn) await tx(async (_, ev) => void ev.push({ to: ['adm'], k: 'a.conf', d: dayConf(c, secret) }), false);
  const [old] = await db()`
    with cut as (select tt.ms((${today}::date + make_interval(hours => ${c.reset})) at time zone 'Asia/Seoul') as at)
    select 1 from cut where exists (select 1 from tt.sessions where day < ${today}::date)
      or exists (select 1 from tt.games where (data->>'at')::bigint < cut.at)
      or exists (select 1 from tt.kv where k = 'popup' and (v->>'at')::bigint < cut.at)`;
  if (!old) return;
  await tx(async (t, ev) => {
    const open = await t<{ id: string }[]>`select id from tt.sessions where day < ${today}::date and closed_at is null`;
    for (const s of open) await closeSession(t, ev, s.id, 'day', 'auto');
    await wipe(t, ev, today, c.reset);
  });
}

/** `until` 영업일이 시작되기 전의 모든 대화를 지운다. null이면 지금까지 전부. */
export async function wipe(t: Tx, ev: Ev[], until: string | null, reset: number) {
  const days = await t<{ d: DayStats }[]>`
    select tt.day_stats(day) as d from (
      select distinct day from tt.sessions where ${until}::date is null or day < ${until}::date) q order by day`;
  for (const { d } of days) {
    const [had] = await t<{ data: DayStats }[]>`select data from tt.days where day = ${d.day}::date`;
    await t`insert into tt.days (day, data) values (${d.day}::date, ${t.json((had ? add(had.data, d) : d) as never)})
      on conflict (day) do update set data = excluded.data`;
  }
  const [cut] = await t<{ at: number; ts: string }[]>`
    select tt.ms(x) as at, x::text as ts from (select case when ${until}::date is null then now()
      else (${until}::date + make_interval(hours => ${reset})) at time zone 'Asia/Seoul' end as x) q`;
  await t`create temp table gone_s on commit drop as
    select id from tt.sessions where closed_at is not null and (${until}::date is null or day < ${until}::date)`;
  await t`create temp table gone_m on commit drop as select id from tt.members where sid in (select id from gone_s)`;
  await t`delete from tt.games where ${until}::date is null or (data->>'at')::bigint < ${cut!.at}`;
  await t`delete from tt.kv where k = 'popup' and (${until}::date is null or (v->>'at')::bigint < ${cut!.at})`;
  // 마감된 게임과 팝업은 삭제하되 일련번호는 유지
  await t`update tt.events set kind = 'nop', data = '{}', targets = '{}'
    where kind in ('game', 'ungame', 'played', 'popup') and (${until}::date is null or at < ${cut!.ts}::timestamptz)`;
  await t`delete from tt.messages where at < ${cut!.ts}::timestamptz`;
  // 다른 서버에서 조회 중일 수 있는 최신 이벤트는 다음 정리까지 유지
  await t`delete from tt.events where at < now() - interval '1 minute'`;
  await t`delete from tt.seats where mid in (select id from gone_m)`;
  await t`delete from tt.rooms r where not exists (select 1 from tt.seats x where x.room = r.id)`;
  await t`delete from tt.posts where sid in (select id from gone_s)`;
  await t`delete from tt.photos where mid in (select id from gone_m)`;
  await t`delete from tt.push where mid in (select id from gone_m)`;
  await t`delete from tt.blocks where mid in (select id from gone_m)`;
  await t`delete from tt.handovers where sid in (select id from gone_s)`;
  await t`delete from tt.members where id in (select id from gone_m)`;
  await t`delete from tt.sessions where id in (select id from gone_s)`;
  await t`delete from tt.kv where k like 'posts:%' and (${until}::text is null or k < ${'posts:' + (until ?? '')})`;
  await t`update tt.logs set note = null where note is not null and at < ${cut!.ts}::timestamptz`;
  await t`delete from tt.reports where at < now() - interval '30 days'`;
  await t`delete from tt.logs where at < now() - interval '90 days'`;
  await t`delete from tt.bans where until < now()`;
  await t`delete from tt.admins where seen_at < now() - interval '30 days'`;
  ev.push({ to: ['all', 'adm'], k: 'reset', d: { at: cut!.at } });
}

function add(a: DayStats, b: DayStats): DayStats {
  const out = { ...a };
  for (const k of ['parties', 'guests', 'men', 'women', 'lobby', 'dms', 'dmMsgs', 'cheers', 'posts', 'calls'] as const) out[k] = a[k] + b[k];
  out.hours = a.hours.map((n, i) => n + (b.hours[i] ?? 0));
  out.byTable = { ...a.byTable };
  for (const [k, n] of Object.entries(b.byTable)) out.byTable[k] = (out.byTable[k] ?? 0) + n;
  return out;
}
