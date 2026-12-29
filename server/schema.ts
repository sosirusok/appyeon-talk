import { GAME_TABLES, GAME_FUNCTIONS } from './game-sql.js';

/**
 * API 노출을 막기 위해 전용 tt 스키마를 사용한다.
 * 트랜잭션 끝에 clock 행을 잠그고 일련번호를 부여해 커밋 순서와 연속성을 보장한다.
 */
export const TABLES_SQL = /* sql */ `
create schema if not exists tt;

create table if not exists tt.kv (
  k text primary key,
  v jsonb not null
);

create table if not exists tt.clock (
  id int primary key,
  seq bigint not null
);
insert into tt.clock values (1, 0) on conflict do nothing;

create table if not exists tt.jobs (
  id text primary key,
  at timestamptz not null
);

create table if not exists tt.events (
  seq bigint primary key,
  targets text[] not null,
  kind text not null,
  data jsonb not null,
  at timestamptz not null default now()
);
create index if not exists events_at on tt.events (at);

create table if not exists tt.tables (
  no smallint primary key,
  code text not null unique,
  lock boolean not null default false,
  code_at timestamptz not null default now()
);

create table if not exists tt.sessions (
  id uuid primary key default gen_random_uuid(),
  no smallint not null,
  day date not null,
  at timestamptz not null default now(),
  line text not null default '',
  quiet boolean not null default false,
  closed_at timestamptz,
  closed_why text,
  closed_by text
);
create unique index if not exists sessions_open on tt.sessions (no) where closed_at is null;
create index if not exists sessions_day on tt.sessions (day);

create table if not exists tt.members (
  id uuid primary key default gen_random_uuid(),
  sid uuid not null,
  nick text not null,
  g char(1) not null check (g in ('m', 'f')),
  face int not null default 0,
  photo uuid,
  dm boolean not null default true,
  token text not null unique,
  device text not null,
  at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  live boolean not null default false,
  conn text,
  vis boolean not null default false,
  hidden boolean not null default false,
  ok_at timestamptz not null default now(),
  mute_at timestamptz,
  lobby_at timestamptz,
  warn int not null default 0,
  left_at timestamptz,
  left_why text
);
create unique index if not exists members_nick on tt.members (sid, nick) where left_at is null;
create index if not exists members_active on tt.members (seen_at) where left_at is null;
create index if not exists members_device on tt.members (device);

create table if not exists tt.rooms (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('dm', 'staff')),
  opener uuid,
  pair text unique,
  open boolean not null default false,
  todo boolean not null default false,
  at timestamptz not null default now(),
  born timestamptz not null default now(),
  ended text
);
-- 직원 호출에서 아직 답하지 않은 첫 글. 처리하면 비운다. 자리가 비워지면 todo만 끄고 남겨서 되돌릴 때 되살린다
alter table tt.rooms add column if not exists ask bigint;

create table if not exists tt.seats (
  room uuid not null,
  mid uuid not null,
  at timestamptz not null default now(),
  since bigint not null default 0,
  read bigint not null default 0,
  out_at timestamptz,
  primary key (room, mid)
);
create index if not exists seats_mid on tt.seats (mid);

create table if not exists tt.messages (
  id bigint primary key,
  room uuid,
  mid uuid,
  cid text,
  kind text not null,
  data jsonb not null,
  at timestamptz not null default now(),
  del boolean not null default false
);
create index if not exists messages_room on tt.messages (room, id desc);
create index if not exists messages_lobby on tt.messages (id desc) where room is null;
create unique index if not exists messages_cid on tt.messages (mid, cid) where cid is not null;
delete from tt.messages a using tt.messages b where a.mid is null and b.mid is null and a.cid = b.cid and a.id > b.id;
create unique index if not exists messages_desk on tt.messages (cid) where mid is null and cid is not null;

create table if not exists tt.posts (
  id uuid primary key default gen_random_uuid(),
  sid uuid not null unique,
  mid uuid not null,
  m smallint not null,
  f smallint not null,
  want text not null,
  title text not null,
  at timestamptz not null default now(),
  until timestamptz not null
);

create table if not exists tt.blocks (
  mid uuid not null,
  device text not null,
  primary key (mid, device)
);

create table if not exists tt.photos (
  id uuid primary key default gen_random_uuid(),
  mid uuid not null,
  mime text not null,
  data bytea not null,
  at timestamptz not null default now()
);

create table if not exists tt.push (
  endpoint text primary key,
  mid uuid not null,
  sub jsonb not null
);
create index if not exists push_mid on tt.push (mid);

-- new: sid(지금 앉아 있는 팀)를 비워 달라는 새 손님. back: sid(퇴장 처리된 팀)에 있던 사람이 같은 자리로 돌아오려 함
create table if not exists tt.handovers (
  id uuid primary key default gen_random_uuid(),
  no smallint not null,
  sid uuid not null,
  ticket text not null unique,
  state text not null default 'asking',
  nick text not null,
  g char(1) not null,
  at timestamptz not null default now(),
  until timestamptz not null
);
alter table tt.handovers add column if not exists kind text not null default 'new';
alter table tt.handovers add column if not exists mode text not null default 'new';
alter table tt.handovers add column if not exists face int not null default 0;
alter table tt.handovers add column if not exists device text;
-- 내보낸 손님이면 지금 앉은 손님에게 묻지 않고 직원만 정한다
alter table tt.handovers add column if not exists kick boolean not null default false;
alter table tt.handovers add column if not exists done_at timestamptz;
-- 돌아온 손님이 들어가도 된다고 한 바로 그 팀. 그사이 자리가 또 바뀌었으면 이 표로는 못 들어간다
alter table tt.handovers add column if not exists goal uuid;
create index if not exists handovers_sid on tt.handovers (sid);
create index if not exists handovers_device on tt.handovers (device);

create table if not exists tt.reports (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  data jsonb not null,
  device text,
  done jsonb
);

create table if not exists tt.bans (
  id uuid primary key default gen_random_uuid(),
  device text not null,
  who text not null,
  by text not null,
  at timestamptz not null default now(),
  until timestamptz
);
create index if not exists bans_device on tt.bans (device);

create table if not exists tt.admins (
  token text primary key,
  name text not null,
  at timestamptz not null default now(),
  seen_at timestamptz not null default now()
);

create table if not exists tt.desk_push (
  endpoint text primary key,
  token text not null references tt.admins (token) on delete cascade,
  sub jsonb not null
);

create table if not exists tt.logs (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  who text not null,
  what text not null
);
-- 손님이 쓴 글이 들어가는 곳은 여기뿐이다. 영업이 끝나면 대화와 함께 지운다
alter table tt.logs add column if not exists note text;

create table if not exists tt.days (
  day date primary key,
  data jsonb not null
);

create table if not exists tt.limits (
  k text primary key,
  n int not null,
  reset_at timestamptz not null
);

${GAME_TABLES}
revoke all on schema tt from public;
`;

export const FUNCS_SQL = /* sql */ `
create or replace function tt.ms(p timestamptz) returns bigint
language sql stable parallel safe as $$ select (extract(epoch from p) * 1000)::bigint $$;

-- 요청 횟수 제한. 0이면 통과, 아니면 기다려야 하는 초
create or replace function tt.hit(p_k text, p_max int, p_secs int) returns int
language sql as $$
  insert into tt.limits as l (k, n, reset_at)
  values (p_k, 1, now() + make_interval(secs => p_secs))
  on conflict (k) do update set
    n = case when l.reset_at < now() then 1 else l.n + 1 end,
    reset_at = case when l.reset_at < now() then excluded.reset_at else l.reset_at end
  returning case when n > p_max then ceil(extract(epoch from reset_at - now()))::int + 1 else 0 end
$$;

-- 이벤트 기록 + 모든 서버에 즉시 알림. 트랜잭션의 마지막 문장으로만 쓴다.
create or replace function tt.put(p_to text[], p_kind text, p_data jsonb) returns bigint
language plpgsql as $$
declare s bigint; load text;
begin
  update tt.clock set seq = seq + 1 where id = 1 returning seq into s;
  insert into tt.events (seq, targets, kind, data) values (s, p_to, p_kind, p_data);
  load := jsonb_build_array(s, to_jsonb(p_to), p_kind, p_data)::text;
  if octet_length(load) > 7800 then load := jsonb_build_array(s)::text; end if;
  perform pg_notify('tt', load);
  return s;
end $$;

-- 여러 이벤트를 순서대로. k가 'tell'이면 안내 메시지로 남긴다.
create or replace function tt.emit(p jsonb) returns bigint
language plpgsql as $$
declare e jsonb; d jsonb; s bigint;
begin
  for e in select value from jsonb_array_elements(p) loop
    d := e -> 'd';
    if e ->> 'k' = 'tell' then
      perform tt.tell((d ->> 'room')::uuid, d ->> 'kind', d ->> 'staff', coalesce(d ->> 'b', ''), null, d -> 'who');
    else
      s := tt.put(array(select jsonb_array_elements_text(e -> 'to')), e ->> 'k', d);
    end if;
  end loop;
  return s;
end $$;

create or replace function tt.who(m tt.members, p_no int) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', m.id, 't', p_no, 'nick', m.nick, 'g', m.g, 'face', m.face, 'photo', m.photo)
$$;

create or replace function tt.member(m tt.members, p_no int) returns jsonb
language sql stable as $$
  select tt.who(m, p_no) || jsonb_build_object('on', m.live, 'dm', m.dm)
$$;

create or replace function tt.me(m tt.members, p_no int) returns jsonb
language sql stable as $$
  select tt.member(m, p_no) || jsonb_build_object(
    'sid', m.sid,
    'mute', case when m.mute_at > now() then tt.ms(m.mute_at) end,
    'ok', tt.ms(m.ok_at), 'at', tt.ms(m.at))
$$;

create or replace function tt.adm(m tt.members, p_no int) returns jsonb
language sql stable as $$
  select tt.me(m, p_no) || jsonb_build_object(
    'seen', tt.ms(m.seen_at), 'hidden', m.hidden, 'warn', m.warn)
$$;

create or replace function tt.table_of(s tt.sessions) returns jsonb
language sql stable as $$
  select jsonb_build_object('no', s.no, 'at', tt.ms(s.at), 'line', s.line, 'quiet', s.quiet)
$$;

create or replace function tt.adm_table(p_no int) returns jsonb
language sql stable as $$
  select jsonb_build_object('no', t.no, 'lock', t.lock, 'sid', s.id,
    'at', coalesce(tt.ms(s.at), 0), 'line', coalesce(s.line, ''), 'quiet', coalesce(s.quiet, false))
  from tt.tables t left join tt.sessions s on s.no = t.no and s.closed_at is null
  where t.no = p_no
$$;

create or replace function tt.post_of(p tt.posts) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', p.id, 't', s.no, 'by', tt.who(m, s.no), 'm', p.m, 'f', p.f, 'want', p.want,
    'title', p.title, 'at', tt.ms(p.at), 'until', tt.ms(p.until))
  from tt.sessions s, tt.members m where s.id = p.sid and m.id = p.mid
$$;

-- 비운 자리의 모집글은 되돌릴 때 되살리려고 남겨 두지만 아무에게도 보이지 않는다
create or replace function tt.board() returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(tt.post_of(p) order by p.at desc), '[]'::jsonb)
  from tt.posts p join tt.sessions s on s.id = p.sid and s.closed_at is null where p.until > now()
$$;

-- p_since: 중간에 들어온 사람에게 그 전 대화가 보이지 않게 하는 경계
create or replace function tt.room_of(p uuid, p_since bigint default 0) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', r.id, 'k', r.kind, 'at', tt.ms(r.at), 'from', r.opener, 'open', r.open,
    'end', r.ended, 'todo', r.todo, 'ask', r.ask,
    'since', (select tt.ms(x.at) from tt.messages x where x.id = r.ask),
    'asks', case when r.ask is not null then (
      select jsonb_agg(q.b order by q.id) from (
        select x.id, left(x.data ->> 'b', 140) as b from tt.messages x
        where x.room = r.id and x.id >= r.ask and x.mid is not null and not x.del order by x.id desc limit 50) q) end,
    'last', (select x.data from tt.messages x where x.room = r.id and x.id > p_since and x.kind <> 'info' order by x.id desc limit 1),
    'who', coalesce((
      select jsonb_agg(tt.who(m, s.no) || jsonb_build_object('read', x.read, 'out', x.out_at is not null) order by x.at, m.id)
      from tt.seats x join tt.members m on m.id = x.mid join tt.sessions s on s.id = m.sid
      where x.room = r.id), '[]'::jsonb))
  from tt.rooms r where r.id = p
$$;

-- 메시지 한 통을 한 번의 왕복으로 처리한다: 자격 확인 → 기록 → 전 서버 알림
create or replace function tt.say(
  p_mid uuid, p_room uuid, p_cid text, p_kind text, p_body text, p_re bigint,
  p_freeze boolean, p_slow int, p_recheck int, p_first int
) returns jsonb
language plpgsql as $$
declare
  me tt.members; t int; closed timestamptz;
  r tt.rooms; msg jsonb; re jsonb; s bigint; dest text[]; peers uuid[]; n int; gap int;
begin
  select m.* into me from tt.members m where m.id = p_mid;
  if not found or me.left_at is not null then return '{"err":"gone"}'; end if;
  select x.no, x.closed_at into t, closed from tt.sessions x where x.id = me.sid;
  if t is null or closed is not null then return '{"err":"gone"}'; end if;

  select x.data into msg from tt.messages x where x.mid = p_mid and x.cid = p_cid;
  if found then return jsonb_build_object('ok', msg, 'dup', true); end if;

  if p_room is null then
    if p_freeze then return '{"err":"frozen"}'; end if;
  else
    select x.* into r from tt.rooms x where x.id = p_room for update;
    if not found then return '{"err":"ended"}'; end if;
  end if;

  -- 직원과의 대화는 금지 중이거나 QR 확인이 늦었어도 막지 않는다
  if me.mute_at > now() and (p_room is null or r.kind = 'dm') then
    return jsonb_build_object('err', 'muted', 'at', tt.ms(me.mute_at));
  end if;
  if p_recheck > 0 and me.ok_at < now() - make_interval(hours => p_recheck)
     and (p_room is null or r.kind = 'dm') then
    return '{"err":"rescan"}';
  end if;

  if p_room is null then
    if p_slow > 0 and me.lobby_at is not null then
      gap := ceil(p_slow - extract(epoch from now() - me.lobby_at));
      if gap > 0 then return jsonb_build_object('err', 'slow', 'at', gap); end if;
    end if;
    update tt.members set lobby_at = now() where id = p_mid;
    dest := array['all'];
  else
    -- 읽음 표시(read)도 같은 줄을 고친 뒤 번호를 받는다. 여기서 먼저 잠가야 서로 물리지 않는다.
    perform 1 from tt.seats x where x.room = p_room and x.mid = p_mid and x.out_at is null for update;
    if r.ended is not null or not found then return '{"err":"ended"}'; end if;
    if r.kind = 'dm' and not r.open then
      if r.opener = p_mid then
        select count(*) into n from tt.messages x where x.room = p_room and x.mid = p_mid;
        if n >= p_first then return '{"err":"wait"}'; end if;
      else
        r.open := true;
      end if;
    end if;
    select array_agg('m:' || x.mid), array_agg(x.mid) filter (where x.mid <> p_mid)
      into dest, peers
      from tt.seats x where x.room = p_room and x.out_at is null;
    if r.kind = 'staff' then dest := dest || array['adm']; end if;
  end if;

  if p_re is not null then
    select jsonb_build_object('id', x.id,
             'n', coalesce(x.data -> 'who' ->> 't' || '테이블(' || (x.data -> 'who' ->> 'nick') || ')', '직원'),
             'b', case when x.del then '삭제된 메시지' when x.kind = 'cheers' then '짠!' else left(x.data ->> 'b', 60) end)
      into re
      from tt.messages x where x.id = p_re and x.room is not distinct from p_room;
  end if;

  update tt.clock set seq = seq + 1 where id = 1 returning seq into s;
  msg := jsonb_strip_nulls(jsonb_build_object('id', s, 'k', p_kind, 'b', p_body, 'at', tt.ms(clock_timestamp()), 'cid', p_cid, 're', re))
         || jsonb_build_object('who', tt.who(me, t));
  begin
    insert into tt.messages (id, room, mid, cid, kind, data) values (s, p_room, p_mid, p_cid, p_kind, msg);
  exception when unique_violation then
    -- 같은 전송이 동시에 두 번 들어온 경우. 번호에 빈칸이 생기지 않게 빈 이벤트로 채운다.
    insert into tt.events (seq, targets, kind, data) values (s, '{}', 'nop', '{}');
    perform pg_notify('tt', jsonb_build_array(s, '[]'::jsonb, 'nop', '{}'::jsonb)::text);
    select x.data into msg from tt.messages x where x.mid = p_mid and x.cid = p_cid;
    return jsonb_build_object('ok', msg, 'dup', true);
  end;

  if p_room is not null then
    update tt.rooms set at = now(), open = r.open, todo = (r.kind = 'staff'),
      ask = case when r.kind = 'staff' then coalesce(ask, s) end where id = p_room;
    update tt.seats set read = s where room = p_room and mid = p_mid;
  end if;

  declare
    ev jsonb := jsonb_build_object('r', coalesce(p_room::text, 'lobby'), 'm', msg);
    load text;
  begin
    insert into tt.events (seq, targets, kind, data) values (s, dest, 'msg', ev);
    load := jsonb_build_array(s, to_jsonb(dest), 'msg', ev)::text;
    if octet_length(load) > 7800 then load := jsonb_build_array(s)::text; end if;
    perform pg_notify('tt', load);
  end;
  return jsonb_build_object('ok', msg, 'to', to_jsonb(coalesce(peers, '{}')), 'staff', r.kind = 'staff');
end $$;

-- 직원 글과 안내 글(입장, 초대 등)
create or replace function tt.tell(p_room uuid, p_kind text, p_staff text, p_body text, p_cid text, p_who jsonb) returns jsonb
language plpgsql as $$
declare s bigint; msg jsonb; dest text[]; ev jsonb; load text; k text;
begin
  if p_room is null then
    dest := array['all'];
  else
    select x.kind into k from tt.rooms x where x.id = p_room;
    select coalesce(array_agg('m:' || x.mid), '{}') into dest from tt.seats x where x.room = p_room and x.out_at is null;
    if k = 'staff' then dest := dest || array['adm']; end if;
  end if;
  if p_cid is not null then
    -- 답을 못 받아 다시 보낸 직원 메시지는 한 번만 올린다
    perform 1 from tt.clock where id = 1 for update;
    select x.data into msg from tt.messages x where x.mid is null and x.cid = p_cid;
    if found then return msg; end if;
  end if;
  update tt.clock set seq = seq + 1 where id = 1 returning seq into s;
  msg := jsonb_strip_nulls(jsonb_build_object('id', s, 'k', p_kind, 'b', p_body, 'at', tt.ms(clock_timestamp()), 'cid', p_cid, 'staff', p_staff))
         || jsonb_build_object('who', p_who);
  insert into tt.messages (id, room, cid, kind, data) values (s, p_room, p_cid, p_kind, msg);
  ev := jsonb_build_object('r', coalesce(p_room::text, 'lobby'), 'm', msg);
  insert into tt.events (seq, targets, kind, data) values (s, dest, 'msg', ev);
  load := jsonb_build_array(s, to_jsonb(dest), 'msg', ev)::text;
  if octet_length(load) > 7800 then load := jsonb_build_array(s)::text; end if;
  perform pg_notify('tt', load);
  return msg;
end $$;

create or replace function tt.day_stats(p_day date) returns jsonb
language sql stable as $$
  with s as (select * from tt.sessions where day = p_day),
       m as (select m.* from tt.members m join s on s.id = m.sid),
       x as (select x.* from tt.messages x where x.at >= (select min(at) from s))
  select jsonb_build_object(
    'day', p_day::text,
    'parties', (select count(*) from s),
    'guests', (select count(distinct device) from m),
    'men', (select count(distinct device) from m where g = 'm'),
    'women', (select count(distinct device) from m where g = 'f'),
    'lobby', (select count(*) from x where room is null and kind in ('text', 'cheers')),
    'dms', (select count(*) from tt.rooms r where r.kind = 'dm' and r.born >= (select min(at) from s)),
    'dmMsgs', (select count(*) from x join tt.rooms r on r.id = x.room and r.kind = 'dm' where x.kind in ('text', 'cheers')),
    'cheers', (select count(*) from x where kind = 'cheers'),
    'calls', (select count(*) from x where kind = 'call'),
    'posts', coalesce((select (v ->> 'n')::int from tt.kv where k = 'posts:' || p_day), 0),
    'hours', (select jsonb_agg(coalesce(c, 0) order by h) from generate_series(0, 23) h
              left join (select extract(hour from at at time zone 'Asia/Seoul')::int hh, count(*) c from x
                         where kind in ('text', 'cheers') group by 1) q on q.hh = h),
    'byTable', coalesce((select jsonb_object_agg(no, c) from (select no, count(*) c from s group by no) q), '{}'::jsonb)
  )
$$;

create or replace function tt.ask_of(h tt.handovers) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', h.id, 'no', h.no, 'until', tt.ms(h.until),
    'k', case when h.kind = 'back' then 'mate' when h.state = 'claim' then 'scan' else 'here' end,
    'who', jsonb_build_object('nick', h.nick, 'g', h.g, 'face', h.face))
$$;

create or replace function tt.handover_of(h tt.handovers) returns jsonb
language sql stable as $$
  select jsonb_build_object('id', h.id, 'sid', h.sid, 'no', h.no, 'at', tt.ms(h.at), 'until', tt.ms(h.until),
    'kind', h.kind, 'mode', h.mode, 'state', h.state, 'nick', h.nick, 'g', h.g, 'kick', h.kick, 'auto', false,
    'left', case when h.kind = 'back' then (select tt.ms(s.closed_at) from tt.sessions s where s.id = h.sid) end)
$$;

${GAME_FUNCTIONS}
create or replace function tt.snap(p_mid uuid) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'seq', (select seq from tt.clock where id = 1),
    'now', tt.ms(clock_timestamp()),
    'games', tt.games_for(p_mid), 'popup', tt.popup(),
    'me', (select tt.me(m, s.no) from tt.members m join tt.sessions s on s.id = m.sid where m.id = p_mid),
    'tables', coalesce((
      select jsonb_agg(tt.table_of(s) order by s.no) from tt.sessions s where s.closed_at is null
        and exists (select 1 from tt.members m where m.sid = s.id and m.left_at is null and not m.hidden)), '[]'::jsonb),
    'members', coalesce((
      select jsonb_agg(tt.member(m, s.no) order by s.no, m.at) from tt.members m
      join tt.sessions s on s.id = m.sid and s.closed_at is null
      where m.left_at is null and not m.hidden), '[]'::jsonb),
    'posts', tt.board(),
    'lobby', coalesce((
      select jsonb_agg(q.data order by q.id) from (
        select x.id, x.data from tt.messages x where x.room is null order by x.id desc limit 60) q), '[]'::jsonb),
    'rooms', coalesce((
      select jsonb_agg(tt.room_of(x.room, x.since) || jsonb_build_object('unread', (
        select count(*) from tt.messages g where g.room = x.room and g.id > greatest(x.read, x.since)
          and g.mid is distinct from p_mid and g.kind <> 'info' and not g.del)))
      from tt.seats x where x.mid = p_mid and x.out_at is null), '[]'::jsonb),
    'blocks', coalesce((
      select jsonb_agg(m.id) from tt.blocks b join tt.members m on m.device = b.device where b.mid = p_mid), '[]'::jsonb),
    'asks', coalesce((
      select jsonb_agg(tt.ask_of(h) order by h.at) from tt.members m join tt.sessions s on s.id = m.sid
      join tt.handovers h on h.no = s.no and h.until > now() and (
        h.kind = 'new' and h.sid = m.sid and h.state in ('asking', 'claim') and not exists (
          select 1 from tt.handovers o where o.sid = h.sid and o.kind = 'new' and o.state = h.state and (o.at, o.id) < (h.at, h.id))
        or h.kind = 'back' and h.mode = 'with' and h.state = 'staff' and not h.kick)
      where m.id = p_mid), '[]'::jsonb)
  )
$$;

create or replace function tt.report_of(r tt.reports) returns jsonb
language sql stable as $$
  select r.data || jsonb_build_object('id', r.id, 'at', tt.ms(r.at), 'done', r.done)
$$;

create or replace function tt.adm_snap() returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'seq', (select seq from tt.clock where id = 1),
    'now', tt.ms(clock_timestamp()),
    'games', tt.games_for(null), 'popup', tt.popup(),
    'tables', (select jsonb_agg(tt.adm_table(no) order by no) from tt.tables),
    'members', coalesce((
      select jsonb_agg(tt.adm(m, s.no) order by s.no, m.at) from tt.members m
      join tt.sessions s on s.id = m.sid and s.closed_at is null
      where m.left_at is null), '[]'::jsonb),
    'posts', tt.board(),
    'lobby', coalesce((
      select jsonb_agg(q.data order by q.id) from (
        select x.id, x.data from tt.messages x where x.room is null order by x.id desc limit 80) q), '[]'::jsonb),
    'rooms', coalesce((
      select jsonb_agg(tt.room_of(r.id) order by r.at desc) from tt.rooms r where r.kind = 'staff'), '[]'::jsonb),
    'reports', coalesce((
      select jsonb_agg(tt.report_of(q)) from (
        select * from tt.reports r where r.done is null or r.at > now() - interval '2 days' order by r.at desc limit 60) q), '[]'::jsonb),
    'handovers', coalesce((
      select jsonb_agg(tt.handover_of(h) order by h.at) from tt.handovers h
      where h.state in ('asking', 'claim', 'staff') and h.until > now() - interval '5 seconds'), '[]'::jsonb)
  )
$$;
`;
