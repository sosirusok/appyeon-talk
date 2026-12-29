import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import { label, MAX, TABLES } from '../shared/rules.js';
import type { AdminApi, AdmRoom, Ban, DayStats, ErrCode, FullConf, LogRow, Msg, QrRow, Report } from '../shared/types.js';
import * as ck from './check.js';
import { bizDay, conf, dayConf, db, dropConf, Fail, guess, hash, keys, limit, newCode, newToken, publicConf, tx, type Ev, type Tx } from './db.js';
import { env } from './env.js';
import { adminGames, refreshGames } from './games.js';
import { hearers, staffRoom } from './guest.js';
import { wipe } from './jobs.js';
import { closeSession, leave, moveAll, reopen, settle, showMembers, showRooms, showTable, withdraw } from './party.js';
import { notify, validSub } from './push.js';

type Out<M extends keyof AdminApi> = Promise<AdminApi[M][1]>;
interface Ctx {
  name: string;
  token: string;
}
const fail = (code: ErrCode, at?: number): never => {
  throw new Fail(code, at);
};

// 로그인

const sha = (s: string) => createHash('sha256').update(s).digest();
interface Pw {
  salt: string;
  hash: string;
  /** 비밀번호 변경 시점의 환경변수 해시. 환경변수가 바뀌면 새 환경변수로 인증한다. */
  env: string;
}

async function checkPassword(pw: string): Promise<boolean> {
  if (!env.adminPassword) return false;
  const [r] = await db()<{ v: Pw }[]>`select v from tt.kv where k = 'admin'`;
  if (r && r.v.env === hash(env.adminPassword)) {
    return timingSafeEqual(scryptSync(pw, r.v.salt, 32), Buffer.from(r.v.hash, 'hex'));
  }
  return timingSafeEqual(sha(pw), sha(env.adminPassword));
}

/** 등록 기기의 로그인 실패 횟수를 공유 IP와 분리하기 위한 서명. 인증 권한은 없다. */
const deskSig = (id: string, secret: string) => createHmac('sha256', secret).update(`desk:${id}`).digest('base64url').slice(0, 22);
async function deskOf(x: string | undefined): Promise<string | null> {
  const [id, sig] = (x ?? '').split('.');
  if (!id || !sig) return null;
  return timingSafeEqual(sha(sig), sha(deskSig(id, (await keys()).secret))) ? id : null;
}

export async function login(raw: unknown, ip: string): Out<'login'> {
  const p = ck.take(raw, { pw: ck.str(1, 200), name: ck.text(8), desk: ck.opt(ck.str(1, 80)) });
  const known = await deskOf(p.desk);
  if (!(await guess(known ? `login:d:${known}` : `login:${ip}`, 10, 600, () => checkPassword(p.pw)))) return fail('auth');
  const token = newToken();
  await db()`insert into tt.admins (token, name) values (${hash(token)}, ${p.name})`;
  await log(p.name, '로그인');
  const id = known ?? randomBytes(9).toString('base64url');
  return { token, name: p.name, desk: `${id}.${deskSig(id, (await keys()).secret)}` };
}

export async function adminOf(token: string): Promise<Ctx | null> {
  const key = hash(token);
  const [r] = await db()<{ name: string }[]>`
    update tt.admins set seen_at = now() where token = ${key} and seen_at > now() - interval '30 days' returning name`;
  return r ? { name: r.name, token: key } : null;
}

const log = (who: string, what: string, t: Tx | ReturnType<typeof db> = db(), note: string | null = null) =>
  t`insert into tt.logs (who, what, note) values (${who}, ${what}, ${note})`;

async function logout(c: Ctx, raw: unknown): Out<'logout'> {
  const p = ck.take(raw, { all: ck.opt(ck.bool) });
  await tx(async (t, ev) => {
    const rows = await t<{ token: string }[]>`delete from tt.admins where ${!!p.all}::boolean and token <> ${c.token} or not ${!!p.all}::boolean and token = ${c.token} returning token`;
    for (const r of rows) ev.push({ to: [`a:${r.token}`], k: 'a.logout', d: {} });
    if (p.all) await log(c.name, '다른 기기 모두 로그아웃', t);
  }, false);
  return null;
}

// 테이블

const NO = ck.int(1, TABLES);
/** 테이블 복원 기한(초) */
export const UNDO = 60;

async function openAt(t: Tx, no: number): Promise<string> {
  const [s] = await t<{ id: string }[]>`select id from tt.sessions where no = ${no} and closed_at is null`;
  return s?.id ?? fail('missing');
}

async function nameOf(t: Tx, mid: string): Promise<{ name: string; device: string; t: number }> {
  const [m] = await t<{ no: number; nick: string; device: string }[]>`
    select s.no, m.nick, m.device from tt.members m join tt.sessions s on s.id = m.sid where m.id = ${mid}`;
  if (!m) return fail('missing');
  return { name: label(m.no, m.nick), device: m.device, t: m.no };
}

async function clear(c: Ctx, raw: unknown): Out<'clear'> {
  const p = ck.take(raw, { no: NO, sid: ck.uuid });
  return tx(async (t, ev) => {
    // 중복 요청에는 최초 결과 반환
    const [d] = await t<{ undo: number }[]>`
      select tt.ms(closed_at) + ${UNDO * 1000}::int as undo from tt.sessions
      where id = ${p.sid} and closed_why = 'staff' and closed_at > now() - make_interval(secs => ${UNDO})`;
    if (d) return { sid: p.sid, undo: d.undo };
    if ((await openAt(t, p.no)) !== p.sid) return fail('changed');
    const undo = Date.now() + UNDO * 1000;
    const r = await closeSession(t, ev, p.sid, 'staff', c.name, undo);
    await log(c.name, `${p.no}번 테이블 퇴장 처리 (${r?.ids.length ?? 0}명)`, t);
    return { sid: p.sid, undo };
  });
}

async function undo(c: Ctx, raw: unknown): Out<'undo'> {
  const p = ck.take(raw, { sid: ck.uuid });
  await tx(async (t, ev) => {
    // 중복 요청
    const [on] = await t`select 1 from tt.sessions where id = ${p.sid} and closed_at is null`;
    if (on) return;
    const no = await reopen(t, ev, p.sid);
    await log(c.name, `${no}번 테이블 퇴장 되돌리기`, t);
  });
  return null;
}

async function seat(c: Ctx, raw: unknown): Out<'seat'> {
  const p = ck.take(raw, { from: NO, to: NO, sid: ck.uuid, into: ck.nil(ck.uuid) });
  if (p.from === p.to) fail('bad');
  await tx(async (t, ev) => {
    const [busy] = await t<{ id: string }[]>`select id from tt.sessions where no = ${p.to} and closed_at is null`;
    if ((await openAt(t, p.from)) !== p.sid || (busy?.id ?? null) !== p.into) fail('changed');
    await moveAll(t, ev, p.sid, p.to);
    await log(c.name, busy ? `${p.from}번을 ${p.to}번 테이블에 합석` : `${p.from}번 → ${p.to}번 자리 이동`, t);
  });
  return null;
}

/** 기기 차단 및 해당 기기의 활성 세션 종료. hours가 0이면 무기한 차단. */
async function shutOut(t: Tx, ev: Ev[], c: Ctx, device: string, name: string, hours: number) {
  // 동시 차단 요청의 중복 등록 방지
  const until = hours ? t`now() + make_interval(hours => ${hours})` : t`null::timestamptz`;
  await t`insert into tt.bans (device, who, by, until) select ${device}, ${name}, ${c.name}, ${until}
    where not exists (select 1 from tt.bans where device = ${device} and (until is null or until > ${until} - interval '10 minutes'))`;
  for (const m of await t<{ id: string }[]>`select id from tt.members where device = ${device} and left_at is null`) await leave(t, ev, m.id, 'ban');
  await withdraw(t, ev, device);
}

async function kick(c: Ctx, raw: unknown): Out<'kick'> {
  const p = ck.take(raw, { who: ck.uuid, ban: ck.opt(ck.int(0, 24 * 365)) });
  await tx(async (t, ev) => {
    const m = await nameOf(t, p.who);
    if (p.ban === undefined) await leave(t, ev, p.who, 'kick');
    else await shutOut(t, ev, c, m.device, m.name, p.ban);
    await log(c.name, `${m.name} 내보내기${p.ban === undefined ? '' : p.ban ? ` + ${p.ban}시간 차단` : ' + 계속 차단'}`, t);
  });
  return null;
}

async function poke(t: Tx, ev: Ev[], mid: string) {
  const [r] = await t<{ me: unknown }[]>`select tt.me(m, s.no) as me from tt.members m join tt.sessions s on s.id = m.sid where m.id = ${mid}`;
  if (r) ev.push({ to: [`m:${mid}`], k: 'me', d: r.me });
  await showMembers(t, ev, [mid]);
}

async function mute(c: Ctx, raw: unknown): Out<'mute'> {
  const p = ck.take(raw, { who: ck.uuid, min: ck.int(0, 24 * 60) });
  await tx(async (t, ev) => {
    const m = await nameOf(t, p.who);
    // 기존 차단 기한이 더 길면 유지
    await t`update tt.members set mute_at = ${p.min ? t`greatest(mute_at, now() + make_interval(mins => ${p.min}))` : t`null`} where id = ${p.who}`;
    await poke(t, ev, p.who);
    await refreshGames(t, ev, [p.who]);
    await log(c.name, p.min ? `${m.name} ${p.min}분 대화 금지` : `${m.name} 대화 금지 해제`, t);
  });
  return null;
}

async function nophoto(c: Ctx, raw: unknown): Out<'nophoto'> {
  const p = ck.take(raw, { who: ck.uuid });
  await tx(async (t, ev) => {
    const m = await nameOf(t, p.who);
    await t`delete from tt.photos where mid = ${p.who}`;
    await t`update tt.members set photo = null where id = ${p.who}`;
    await poke(t, ev, p.who);
    await refreshGames(t, ev, [p.who]);
    await log(c.name, `${m.name} 프로필 사진 삭제`, t);
  });
  return null;
}

async function rename(c: Ctx, raw: unknown): Out<'rename'> {
  const p = ck.take(raw, { who: ck.uuid });
  await tx(async (t, ev) => {
    const m = await nameOf(t, p.who);
    await t`update tt.members m set nick = (
        select '손님' || i from generate_series(1, 40) i
        where not exists (select 1 from tt.members o where o.sid = m.sid and o.left_at is null and o.nick = '손님' || i)
        order by i limit 1) where id = ${p.who}`;
    await poke(t, ev, p.who);
    await refreshGames(t, ev, [p.who]);
    await log(c.name, `${m.name} 닉네임 초기화`, t);
  });
  return null;
}

async function lock(c: Ctx, raw: unknown): Out<'lock'> {
  const p = ck.take(raw, { no: NO, lock: ck.bool });
  await tx(async (t, ev) => {
    await t`update tt.tables set lock = ${p.lock} where no = ${p.no}`;
    await showTable(t, ev, p.no);
    await log(c.name, `${p.no}번 테이블 ${p.lock ? '사용 중지' : '다시 사용'}`, t);
  });
  return null;
}

// 대화

const CID = ck.str(8, 40);

async function say(c: Ctx, raw: unknown): Out<'say'> {
  const p = ck.take(raw, { b: ck.text(MAX.msg, { lines: true }), cid: CID });
  const [r] = await db()<{ m: Msg }[]>`select tt.tell(null, 'staff', ${c.name}, ${p.b}, ${p.cid}, null) as m`;
  return r!.m;
}

async function notice(c: Ctx, raw: unknown): Out<'notice'> {
  const p = ck.take(raw, { b: ck.text(MAX.notice, { empty: true }) });
  await save({ notice: p.b });
  await log(c.name, p.b ? `공지: ${p.b}` : '공지 내림');
  return null;
}

async function hide(c: Ctx, raw: unknown): Out<'hide'> {
  const p = ck.take(raw, { id: ck.id });
  await tx(async (t, ev) => {
    const [m] = await t<{ data: Msg }[]>`
      with o as (select id, data from tt.messages where id = ${p.id} and room is null and not del for update)
      update tt.messages x set del = true, data = (x.data || '{"b":"","del":"staff"}'::jsonb) - 're' from o where x.id = o.id returning o.data`;
    if (!m) return;
    ev.push({ to: ['all'], k: 'del', d: { r: 'lobby', id: p.id, by: 'staff' } });
    const w = m.data.who;
    await log(c.name, `${w ? label(w.t, w.nick) : '직원'} 메시지 가림`, t, m.data.b.slice(0, 80));
  }, false);
  return null;
}

async function unpost(c: Ctx, raw: unknown): Out<'unpost'> {
  const p = ck.take(raw, { id: ck.uuid });
  await tx(async (t, ev) => {
    const [r] = await t<{ title: string; no: number }[]>`
      delete from tt.posts p using tt.sessions s where p.id = ${p.id} and s.id = p.sid returning p.title, s.no`;
    if (!r) return;
    ev.push({ to: ['all'], k: 'unpost', d: { id: p.id } });
    await log(c.name, `${r.no}번 테이블 모집글 내림`, t, r.title);
  }, false);
  return null;
}

const roomNow = async (r: string) => {
  const [d] = await db()<{ d: AdmRoom }[]>`select tt.room_of(id) as d from tt.rooms where id = ${r} and kind = 'staff'`;
  return d?.d ?? fail('missing');
};

async function talk(_: Ctx, raw: unknown): Out<'talk'> {
  const p = ck.take(raw, { who: ck.uuid });
  const id = await tx(async (t, ev) => {
    const [m] = await t`select 1 from tt.members where id = ${p.who} and left_at is null`;
    if (!m) return fail('missing');
    return staffRoom(t, ev, p.who);
  }, 'room');
  return roomNow(id);
}

async function reply(c: Ctx, raw: unknown): Out<'reply'> {
  const p = ck.take(raw, { r: ck.uuid, b: ck.text(MAX.msg, { lines: true }), cid: CID });
  let to: string[] = [];
  const m = await tx(async (t, ev) => {
    const [r] = await t`update tt.rooms set at = now(), todo = false, ask = null where id = ${p.r} and kind = 'staff' and ended is null returning 1`;
    if (!r) return fail('ended');
    const [had] = await t<{ data: Msg }[]>`select data from tt.messages where mid is null and cid = ${p.cid}`;
    if (had) return had.data;
    to = (await hearers(t, p.r)).filter((x) => x.startsWith('m:')).map((x) => x.slice(2));
    const [x] = await t<{ m: Msg }[]>`select tt.tell(${p.r}, 'staff', ${c.name}, ${p.b}, ${p.cid}, null) as m`;
    await showRooms(t, ev, [p.r]);
    return x!.m;
  }, false);
  if (to.length) waitUntil(notify(to, { title: '직원', body: p.b.slice(0, 80), url: `/?r=${p.r}`, tag: `r:${p.r}` }));
  return m;
}

/** 직원의 열람 범위는 전체 채팅과 직원 호출로 제한한다. 개인 대화는 신고에 첨부된 부분만 보관한다. */
async function load(_: Ctx, raw: unknown): Out<'load'> {
  const p = ck.take(raw, { r: ck.str(5, 36), before: ck.opt(ck.id) });
  const room = p.r === 'lobby' ? null : ck.uuid(p.r);
  if (room) await roomNow(room);
  const n = 60;
  const rows = await db()<{ data: Msg }[]>`
    select data from tt.messages where room is not distinct from ${room}::uuid and id < ${p.before ?? Number.MAX_SAFE_INTEGER}
    order by id desc limit ${n + 1}`;
  return { list: rows.slice(0, n).map((r) => r.data).reverse(), more: rows.length > n };
}

async function done(_: Ctx, raw: unknown): Out<'done'> {
  const p = ck.take(raw, { r: ck.uuid, undo: ck.opt(ck.id) });
  await tx(async (t, ev) => {
    const [r] = p.undo
      ? await t`update tt.rooms r set todo = true, ask = ${p.undo} where id = ${p.r} and kind = 'staff' and ask is null and exists (
          select 1 from tt.members m join tt.sessions s on s.id = m.sid and s.closed_at is null where m.id = r.opener) returning 1`
      : await t`update tt.rooms set todo = false, ask = null where id = ${p.r} and kind = 'staff' and todo returning 1`;
    if (r) await showRooms(t, ev, [p.r]);
  }, false);
  return null;
}

// 신고·교대

async function resolve(c: Ctx, raw: unknown): Out<'resolve'> {
  const p = ck.take(raw, { id: ck.uuid, act: ck.text(40), ban: ck.opt(ck.int(0, 24 * 365)) });
  await tx(async (t, ev) => {
    const [old] = await t<{ done: Report['done'] }[]>`select done from tt.reports where id = ${p.id} for update`;
    // 중복 요청
    if (!old || old.done?.act === p.act) return;
    // 신고가 먼저 처리된 경우에도 차단 적용
    if (old.done && p.ban === undefined) return fail('done');
    const [r] = await t<{ d: Report; device: string | null }[]>`
      update tt.reports r set done = ${t.json({ by: c.name, at: Date.now(), act: p.act })} where id = ${p.id} returning tt.report_of(r) as d, r.device`;
    const who = r!.d.target ? label(r!.d.target.t, r!.d.target.nick) : '손님';
    if (p.ban !== undefined && r!.device) await shutOut(t, ev, c, r!.device, who, p.ban);
    ev.push({ to: ['adm'], k: 'a.report', d: r!.d });
    await log(c.name, `${who} 신고 처리: ${p.act}`, t);
  });
  return null;
}

async function decide(c: Ctx, raw: unknown): Out<'decide'> {
  const p = ck.take(raw, { id: ck.uuid, clear: ck.bool, cur: ck.opt(ck.nil(ck.uuid)) });
  await tx(async (t, ev) => {
    const [h] = await t<{ sid: string; no: number; kind: 'new' | 'back'; mode: 'with' | 'new'; kick: boolean; nick: string; state: string }[]>`
      select sid, no, kind, mode, kick, nick, state from tt.handovers where id = ${p.id}`;
    if (!h || h.state === 'cancel') return fail('missing');
    if (h.state === 'clear' || h.state === 'stay') {
      // 동일 응답은 재시도, 다른 응답은 처리 충돌
      return h.state === (p.clear ? 'clear' : 'stay') ? undefined : fail('done');
    }
    if (h.kind === 'new') {
      if (p.clear) await closeSession(t, ev, h.sid, 'replaced', c.name);
      else await settle(t, ev, h.sid, 'new', 'stay');
      await log(c.name, p.clear ? `${h.no}번 테이블 새 손님으로 교대` : `${h.no}번 테이블 기존 손님 유지`, t);
      return;
    }
    // 복귀한 손님을 기존 일행에 합류시키거나 이전 좌석과 대화 복원
    if (p.clear && h.mode === 'new') {
      const [now] = await t<{ id: string }[]>`select id from tt.sessions where no = ${h.no} and closed_at is null`;
      if (p.cur !== undefined && (now?.id ?? null) !== p.cur) return fail('changed');
      if (now) await closeSession(t, ev, now.id, 'replaced', c.name);
      await reopen(t, ev, h.sid, true);
      await settle(t, ev, h.sid, 'back', 'clear', { kick: h.kick });
    } else await settle(t, ev, h.sid, 'back', p.clear ? 'clear' : 'stay', { mode: h.mode, kick: h.kick });
    await log(c.name, `${h.no}번에서 나갔던 ${h.nick}님 ${p.clear ? '다시 들여보냄' : '다시 못 들어오게 함'}`, t);
  });
  return null;
}

// 설정

const confShape = {
  shop: ck.opt(ck.text(12)),
  branch: ck.opt(ck.text(24, { empty: true })),
  notice: ck.opt(ck.text(MAX.notice, { empty: true })),
  freeze: ck.opt(ck.bool),
  slow: ck.opt(ck.int(0, 120)),
  recheck: ck.opt(ck.int(0, 24)),
  wifi: ck.opt(ck.text(60, { empty: true })),
  first: ck.opt(ck.int(1, 20)),
  idle: ck.opt(ck.int(5, 360)),
  reset: ck.opt(ck.int(5, 17)),
  ask: ck.opt(ck.int(15, 120)),
  postMin: ck.opt(ck.int(10, 600)),
  entry: ck.opt(ck.bool),
  filter: ck.opt(ck.bool),
  words: ck.opt(ck.list(ck.text(20), 100)),
  phone: ck.opt(ck.bool),
};

async function save(patch: Partial<FullConf>): Promise<FullConf> {
  const { secret } = await keys();
  const out = await tx(async (t, ev) => {
    const [r] = await t<{ v: FullConf }[]>`
      update tt.kv set v = v || ${t.json(patch as never)} where k = 'conf' returning v`;
    dropConf();
    const full = { ...(await conf()), ...r!.v };
    ev.push(
      { to: ['all'], k: 'conf', d: publicConf(full) },
      { to: ['adm'], k: 'a.conf', d: dayConf(full, secret) },
    );
    return full;
  }, false);
  dropConf();
  return out;
}

async function setConf(c: Ctx, raw: unknown): Out<'conf'> {
  const p = ck.take(raw, confShape);
  const full = await save(p as Partial<FullConf>);
  // 설정 이력용 표시명과 단위
  const names: Record<string, [string, string?]> = {
    shop: ['매장 이름'], branch: ['지점'], notice: ['전광판 공지'], wifi: ['와이파이 안내'], entry: ['오늘의 입장 코드 받기'],
    idle: ["'나간 듯'으로 바뀌는 시간", '분'], ask: ['앞 손님 답을 기다리는 시간', '초'], recheck: ['QR 다시 찍게 하기', '시간마다'], reset: ['하루가 바뀌는 시각', '시'],
    first: ['답장 전에 보낼 수 있는 메시지', '개'], postMin: ['모집글이 떠 있는 시간', '분'], filter: ['욕설 가리기'], phone: ['전체채팅에서 전화번호 가리기'], words: ['가릴 단어'],
  };
  const show = (v: unknown, unit = '') =>
    typeof v === 'boolean' ? (v ? '켬' : '끔') : Array.isArray(v) ? `${v.length}개` : v === 0 ? '안 함' : v === '' ? '비움' : `${String(v).slice(0, 30)}${unit}`;
  const said = Object.entries(p).flatMap(([k, v]) => (names[k] ? [`${names[k][0]}: ${show(v, names[k][1])}`] : []));
  if (p.freeze !== undefined || p.slow !== undefined) said.push(`손님 글쓰기: ${full.freeze ? '직원만' : full.slow ? `${full.slow}초에 한 번` : '모두 쓰기'}`);
  await log(c.name, `설정 변경 — ${said.join(', ')}`);
  return full;
}

async function password(c: Ctx, raw: unknown): Out<'password'> {
  const p = ck.take(raw, { old: ck.str(1, 200), pw: ck.str(6, 200) });
  await limit(`pw:${c.token}`, 6, 600);
  if (!(await checkPassword(p.old))) return fail('auth');
  const salt = randomBytes(16).toString('hex');
  const v: Pw = { salt, hash: scryptSync(p.pw, salt, 32).toString('hex'), env: hash(env.adminPassword) };
  await db()`insert into tt.kv values ('admin', ${db().json(v as never)}) on conflict (k) do update set v = excluded.v`;
  await logout(c, { all: true });
  await log(c.name, '관리자 비밀번호 변경');
  return null;
}

const qrRows = (t: Tx | ReturnType<typeof db>) => t<QrRow[]>`select no, code, lock, tt.ms(code_at) as at from tt.tables order by no`;

async function rotate(c: Ctx, raw: unknown): Out<'rotate'> {
  const p = ck.take(raw, { no: ck.nil(NO) });
  await tx(async (t) => {
    for (let no = p.no ?? 1; no <= (p.no ?? TABLES); no++) await t`update tt.tables set code = ${newCode()}, code_at = now() where no = ${no}`;
    await log(c.name, p.no ? `${p.no}번 QR 새로 발급` : 'QR 33장 전부 새로 발급', t);
  }, false);
  return { list: await qrRows(db()), site: env.site };
}

// 통계·기록

async function stats(): Out<'stats'> {
  const c = await conf();
  const day = bizDay(c.reset);
  const [now] = await db()<{ d: DayStats }[]>`select tt.day_stats(${day}::date) as d`;
  const days = await db()<{ data: DayStats }[]>`select data from tt.days order by day desc limit 60`;
  const had = days.find((d) => d.data.day === day)?.data;
  const today = now!.d;
  if (had) {
    for (const k of ['parties', 'guests', 'men', 'women', 'lobby', 'dms', 'dmMsgs', 'cheers', 'posts', 'calls'] as const) today[k] += had[k];
    today.hours = today.hours.map((n, i) => n + (had.hours[i] ?? 0));
    for (const [k, n] of Object.entries(had.byTable)) today.byTable[k] = (today.byTable[k] ?? 0) + n;
  }
  return { today, days: days.map((d) => d.data).filter((d) => d.day !== day) };
}

async function logs(_: Ctx, raw: unknown): Out<'logs'> {
  const p = ck.take(raw, { before: ck.opt(ck.id) });
  const rows = await db()<LogRow[]>`
    select id, tt.ms(at) as at, who, what, note from tt.logs where id < ${p.before ?? Number.MAX_SAFE_INTEGER} order by id desc limit 61`;
  return { list: rows.slice(0, 60), more: rows.length > 60 };
}

const bans = async (): Out<'bans'> => ({
  list: await db()<Ban[]>`select id, tt.ms(at) as at, tt.ms(until) as until, who, by from tt.bans where until is null or until > now() order by at desc limit 200`,
});

async function unban(c: Ctx, raw: unknown): Out<'unban'> {
  const p = ck.take(raw, { id: ck.uuid });
  const [r] = await db()<{ who: string }[]>`delete from tt.bans where id = ${p.id} returning who`;
  if (r) await log(c.name, `${r.who} 차단 해제`);
  return null;
}

async function push(c: Ctx, raw: unknown): Out<'push'> {
  const p = ck.take(raw, { sub: ck.any });
  if (p.sub === null) {
    await db()`delete from tt.desk_push where token = ${c.token}`;
    return null;
  }
  const sub = validSub(p.sub);
  if (!sub) return fail('bad');
  await db()`insert into tt.desk_push (endpoint, token, sub) values (${sub.endpoint}, ${c.token}, ${db().json(sub as never)})
    on conflict (endpoint) do update set token = excluded.token, sub = excluded.sub`;
  return null;
}

async function closeDay(c: Ctx): Out<'closeDay'> {
  const f = await conf();
  await tx(async (t, ev) => {
    for (const s of await t<{ id: string }[]>`select id from tt.sessions where closed_at is null`) await closeSession(t, ev, s.id, 'day', c.name);
    await wipe(t, ev, null, f.reset);
    await log(c.name, '오늘 영업 마감 — 대화와 사진 모두 삭제', t);
  });
  await save({ closedDay: bizDay(f.reset) });
  return null;
}

async function openDay(c: Ctx): Out<'reopen'> {
  await save({ closedDay: null });
  await log(c.name, '입장 다시 받기');
  return null;
}

export const admin: { [M in Exclude<keyof AdminApi, 'login'>]: (c: Ctx, p: unknown) => Out<M> } = {
  ...adminGames,
  logout,
  clear,
  undo,
  seat,
  kick,
  mute,
  nophoto,
  rename,
  lock,
  say,
  notice,
  hide,
  unpost,
  talk,
  reply,
  load,
  done,
  resolve,
  decide,
  conf: setConf,
  password,
  qr: async () => ({ list: await qrRows(db()), site: env.site }),
  rotate,
  stats,
  logs,
  bans,
  unban,
  push,
  closeDay,
  reopen: openDay,
};
