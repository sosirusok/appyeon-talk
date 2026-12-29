/** 게임 상태와 비공개 입력은 분리한다. 재접속과 실시간 전송은 공개 상태만 쓴다. */
export const GAME_TABLES = /* sql */ `
create table if not exists tt.games (
  id uuid primary key,
  scope text not null check (scope in ('lobby', 'table', 'room')),
  target text not null,
  until bigint not null,
  data jsonb not null,
  unique (scope, target)
);
create index if not exists games_until on tt.games (until);

-- 매장 가위바위보의 아직 공개하지 않은 손. 게임·라운드별 최초 한 건만 받는다.
create table if not exists tt.game_hands (
  game uuid not null references tt.games (id) on delete cascade,
  round int not null check (round between 1 and 5),
  choice text not null check (choice in ('rock', 'paper', 'scissors')),
  primary key (game, round)
);

create table if not exists tt.game_inputs (
  game uuid not null references tt.games (id) on delete cascade,
  round int not null,
  mid uuid not null,
  choice text not null,
  at bigint not null,
  taps bigint[] not null default '{}',
  bucket int not null default 0,
  n int not null default 0,
  primary key (game, round, mid)
);
`;

export const GAME_FUNCTIONS = /* sql */ `
-- 같은 번호로 새 팀이 들어오거나 누군가 자리를 옮겨도 이전 방의 입력을 받지 않는다.
create or replace function tt.game_audience(p_scope text, p_target text) returns text[]
language sql stable as $$
  select case when p_scope = 'lobby' then array['all']
    when p_scope = 'table' then array(
      select 'm:' || m.id from tt.members m join tt.sessions s on s.id = m.sid
      where m.sid = nullif(p_target, 'lobby')::uuid and m.left_at is null and s.closed_at is null)
    else array(
      select 'm:' || x.mid from tt.seats x join tt.rooms r on r.id = x.room
      join tt.members m on m.id = x.mid and m.left_at is null join tt.sessions s on s.id = m.sid and s.closed_at is null
      where x.room = nullif(p_target, 'lobby')::uuid and x.out_at is null and r.kind = 'dm' and r.open and r.ended is null)
  end
$$;

-- 참가 이후에 제재되거나 QR 재확인 기한이 지난 사람도 입력과 추첨에서 제외한다.
create or replace function tt.game_error(m tt.members) returns text
language sql stable as $$
  select case
    when m.left_at is not null or m.hidden or not exists (
      select 1 from tt.sessions s where s.id = m.sid and s.closed_at is null
        and s.day = ((now() at time zone 'Asia/Seoul') - make_interval(hours => (v->>'reset')::int))::date) then 'gone'
    when exists (select 1 from tt.bans b where b.device = m.device and (b.until is null or b.until > now())) then 'banned'
    when m.mute_at > now() then 'muted'
    when (v->>'recheck')::int > 0 and m.ok_at < now() - make_interval(hours => (v->>'recheck')::int) then 'rescan'
  end from tt.kv where k = 'conf'
$$;

create or replace function tt.game_view(g tt.games) returns jsonb
language sql stable as $$
  select case when g.data->>'status' <> 'playing' or g.data->>'kind' = 'tap' then g.data
    else jsonb_set(g.data, '{players}', coalesce((
      select jsonb_agg(p.d || jsonb_build_object('played', a.mid is not null) order by p.ord)
      from jsonb_array_elements(g.data->'players') with ordinality as p(d, ord)
      left join tt.game_inputs a on a.game = g.id and a.round = (g.data->>'round')::int and a.mid = (p.d->>'id')::uuid
    ), '[]'::jsonb)) end
$$;

create or replace function tt.games_for(p_mid uuid) returns jsonb
language sql stable as $$
  select coalesce(jsonb_agg(tt.game_view(g) order by g.data->>'at' desc), '[]'::jsonb) from tt.games g
  where (g.scope = 'lobby' or (p_mid is not null and ('m:' || p_mid) = any(tt.game_audience(g.scope, g.target))))
    and (g.until > tt.ms(now()) or g.data->>'status' = 'playing')
$$;

create or replace function tt.popup() returns jsonb
language sql stable as $$
  select v from tt.kv where k = 'popup' and (v->>'until')::bigint > tt.ms(now())
$$;

-- 입력끼리는 게임 한 줄을 공유 잠금으로 함께 읽는다. 마감·취소는 배타 잠금이라
-- 마감 전에 들어온 모든 입력이 커밋된 뒤에만 순위를 산출한다. 휴대폰 시각·점수는 받지 않는다.
create or replace function tt.game_play(p_mid uuid, p_token text, p_id uuid, p_round int, p_choice text, p_seq bigint) returns jsonb
language plpgsql as $$
declare
  g tt.games; me tt.members; dest text[]; err text; k text;
  ts bigint := tt.ms(statement_timestamp()); elapsed bigint; sec int; accepted int;
begin
  perform pg_advisory_xact_lock_shared(7701);
  select * into me from tt.members where id = p_mid and token = p_token;
  if not found then return '{"err":"gone"}'; end if;
  err := tt.game_error(me);
  if err is not null then return jsonb_build_object('err', err, 'at', tt.ms(me.mute_at)); end if;
  select * into g from tt.games where id = p_id for share;
  if not found then return '{"err":"missing"}'; end if;
  dest := tt.game_audience(g.scope, g.target);
  if g.scope <> 'lobby' and not ('m:' || p_mid) = any(dest) then return '{"err":"missing"}'; end if;
  if g.data->>'status' <> 'playing' or ts >= g.until or p_round <> (g.data->>'round')::int
    or not (g.data->'players' @> jsonb_build_array(jsonb_build_object('id', p_mid, 'active', true)))
    then return '{"err":"ended"}'; end if;
  elapsed := ts - (g.data->>'start')::bigint;
  if elapsed < 0 then return '{"err":"wait"}'; end if;
  k := g.data->>'kind';
  if k = 'tap' and p_choice = 'tap' and p_seq is not null then
    sec := elapsed / 1000;
    insert into tt.game_inputs as i (game, round, mid, choice, at, taps, bucket, n)
      values (p_id, p_round, p_mid, p_choice, ts, array[p_seq], sec, 1)
      on conflict (game, round, mid) do update set
        taps = array_append(i.taps, p_seq), bucket = sec, n = case when sec > i.bucket then 1 else i.n + 1 end
      where not p_seq = any(i.taps) and (sec > i.bucket or (sec = i.bucket and i.n < 20))
      returning cardinality(taps) into accepted;
    if not found then return '{"err":"fast"}'; end if;
  elsif (k = 'rps' and p_choice in ('rock', 'paper', 'scissors'))
    or (k = 'minority' and p_choice in ('A', 'B'))
    or (k in ('quick', 'five') and p_choice = 'tap') then
    insert into tt.game_inputs (game, round, mid, choice, at) values (p_id, p_round, p_mid, p_choice, ts)
      on conflict do nothing;
    if not found then return '{"err":"done"}'; end if;
    accepted := 1;
    perform tt.put(dest, 'played', jsonb_build_object('id', p_id, 'round', p_round, 'who', p_mid));
  else
    return '{"err":"bad"}';
  end if;
  return jsonb_build_object('accepted', accepted);
end $$;
`;
