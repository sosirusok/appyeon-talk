import { seat, tickSeats, asks, bye, clean } from './seats.mjs'
import { chat, rooms, lobby } from './chat.mjs'
import { action, view, advance } from './game.mjs'
export const uuid = () => crypto.randomUUID()
export function check(test, code = 'bad') {
  if (!test) throw new Error(code)
}
const pin = () => String(1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000))
const businessDay = (now, h) => new Date(now + (9 - h) * 3600000).toISOString().slice(0, 10)
const stats = (day) => ({
  day,
  parties: 0,
  guests: 0,
  men: 0,
  women: 0,
  lobby: 0,
  dms: 0,
  dmMsgs: 0,
  cheers: 0,
  posts: 0,
  calls: 0,
  hours: Array(24).fill(0),
  byTable: {},
})
function reset(s, day) {
  if (s.day !== day) {
    if (s.today) s.days = [s.today, ...s.days].slice(0, 60)
    s.today = stats(day)
    s.day = day
    s.conf.closedDay = null
  }
  for (const t of s.tables) Object.assign(t, { sid: null, line: '', quiet: false, at: 0 })
  for (const l of s.logs) l.note = null
  Object.assign(s, { entryCode: pin(), popup: null, seatHistory: {}, seatTickets: {}, gameLimits: [], passes: [] })
  for (const k of ['rooms', 'lobby', 'games', 'posts', 'members', 'handovers', 'typing']) s[k] = []
}
export function initial(now) {
  const s = {
    seq: 1,
    next: 0,
    days: [],
    admins: [],
    bans: [],
    reports: [],
    logs: [],
    logId: 0,
    conf: {
      shop: '압편',
      branch: '압구정편의점 부산서면점',
      notice: '',
      freeze: false,
      slow: 0,
      recheck: 3,
      wifi: '',
      first: 3,
      idle: 40,
      reset: 8,
      ask: 30,
      postMin: 90,
      entry: false,
      filter: true,
      words: [],
      phone: true,
      closedDay: null,
    },
    tables: Array.from({ length: 33 }, (_, i) => ({
      no: i + 1,
      code: uuid().replaceAll('-', '').slice(0, 20),
      lock: false,
      qrAt: now,
    })),
  }
  reset(s, businessDay(now, 8))
  return s
}
export function tick(s, now) {
  const day = businessDay(now, s.conf.reset)
  let dirty = day !== s.day
  if (dirty) reset(s, day)
  for (const k of ['posts', 'passes', 'admins', 'bans', 'reports', 'logs']) {
    const n = s[k].length
    s[k] = s[k].filter((x) =>
      k === 'reports' || k === 'logs'
        ? now - x.at < (k === 'reports' ? 30 : 90) * 86400000
        : x.until == null || x.until > now,
    )
    if (s[k].length !== n) dirty = true
  }
  if (s.reportDevices)
    for (const key of Object.keys(s.reportDevices))
      if (!s.reports.some((r) => r.id === key)) delete s.reportDevices[key]
  return [tickSeats(s, now), advance(s, now), dirty].some(Boolean)
}
function member(m, now) {
  const { id, t, nick, g, face, photo, dm } = m
  return { id, t, nick, g, face, photo, dm, on: !m.hidden && m.seen >= now - 55000 }
}
export const self = (m, now) => ({ ...member(m, now), sid: m.sid, mute: m.mute, ok: m.ok, at: m.at })
export function identify(s, k, t, now) {
  check(k === 'admin' || k === 'guest')
  if (typeof t !== 'string' || t.length < 16) return null
  return k === 'admin' ? s.admins.find((a) => a.token === t && a.until > now) : s.members.find((m) => m.token === t)
}
export function sync(s, k, t, now) {
  const u = identify(s, k, t, now),
    admin = k === 'admin',
    me = admin ? null : u
  if (!u || u.left != null) return { bye: bye(s, me, now) }
  const a = {
    seq: s.seq,
    now,
    vapid: '',
    posts: s.posts.filter((x) => !me?.blocks.includes(x.by.id)),
    rooms: rooms(s, me, admin),
    lobby: lobby(s, me, admin),
    ...view(s, me, admin, now),
  }
  const active = s.members.filter((m) => m.left == null)
  if (admin)
    return {
      snap: {
        ...a,
        staff: u.name,
        day: s.day,
        conf: s.conf,
        code: s.entryCode,
        reports: s.reports,
        handovers: s.handovers,
        tables: s.tables.map(({ no, lock, sid, at, line, quiet }) => ({ no, lock, sid, at, line, quiet })),
        members: active.map((m) => ({
          ...self(m, now),
          hidden: !!m.hidden,
          seen: m.seen,
          warn: s.reports.filter((r) => r.target?.id === m.id).length,
        })),
      },
    }
  const { shop, branch, notice, freeze, slow, recheck, wifi, first } = s.conf
  return {
    snap: {
      ...a,
      me: self(me, now),
      blocks: me.blocks,
      asks: asks(s, me),
      conf: { shop, branch, notice, freeze, slow, recheck, wifi, first },
      tables: s.tables.filter((t) => t.sid).map(({ no, at, line, quiet }) => ({ no, at, line, quiet })),
      members: active.filter((m) => !m.hidden || m.id === me.id).map((m) => member(m, now)),
    },
  }
}
const ranges = {
  idle: [5, 360],
  reset: [5, 17],
  first: [1, 20],
  slow: [0, 120],
  recheck: [0, 24],
  ask: [15, 120],
  postMin: [10, 600],
}
function configure(c, p) {
  for (const [key, v] of Object.entries(p)) {
    check(Object.hasOwn(c, key) && key !== 'closedDay')
    if (key === 'words') {
      check(Array.isArray(v) && v.length <= 100)
      c.words = v.map((w) => clean(w, 20)).filter(Boolean)
    } else if (typeof c[key] === 'boolean') {
      check(typeof v === 'boolean')
      c[key] = v
    } else if (typeof c[key] === 'number') {
      const [l, h] = ranges[key]
      check(Number.isInteger(v) && v >= l && v <= h)
      c[key] = v
    } else {
      const value = clean(v, { shop: 12, branch: 24, wifi: 60, notice: 80 }[key])
      check(key !== 'shop' || value)
      c[key] = value
    }
  }
  return c
}
const operations = {
  login: '로그인',
  logout: '로그아웃',
  conf: '설정 변경',
  password: '비밀번호 변경',
  clear: '테이블 정리',
  undo: '퇴장 취소',
  seat: '자리 이동',
  kick: '퇴장',
  mute: '대화 제한',
  lock: '테이블 잠금 변경',
  rotate: 'QR 재발급',
  notice: '공지 변경',
  popup: '팝업 변경',
  closeDay: '영업 마감',
  reopen: '영업 재개',
  gameCreate: '게임 열기',
  gameStart: '게임 시작',
  gameCancel: '게임 취소',
  resolve: '신고 처리',
  hide: '메시지 숨김',
  unban: '차단 해제',
}
function manage(s, t, m, p, now, site) {
  switch (m) {
    case 'logout':
      s.admins = s.admins.filter((x) => !p.all && x.token !== t)
      return null
    case 'notice':
      s.conf.notice = clean(p.b, 80)
      return null
    case 'conf':
      return configure(s.conf, p)
    case 'rotate':
    case 'qr': {
      if (m === 'rotate') {
        check(p.no === null || s.tables.some((x) => x.no === p.no))
        for (const x of s.tables)
          if (p.no === null || p.no === x.no) {
            x.code = uuid().replaceAll('-', '').slice(0, 20)
            x.qrAt = now
          }
      }
      return { site, list: s.tables.map(({ no, code, lock, qrAt }) => ({ no, code, lock, at: qrAt })) }
    }
    case 'stats':
      return { today: s.today, days: s.days }
    case 'logs': {
      const rows = s.logs.filter((x) => !p.before || x.id < p.before)
      return { list: rows.slice(0, 60), more: rows.length > 60 }
    }
    case 'bans':
      return { list: s.bans.map(({ id, at, until, who, by }) => ({ id, at, until, who, by })) }
    case 'unban':
      s.bans = s.bans.filter((x) => x.id !== p.id)
      return null
    case 'closeDay':
      reset(s, s.day)
      s.conf.closedDay = s.day
      return null
    case 'reopen':
      s.conf.closedDay = null
      return null
    default:
      throw new Error('bad')
  }
}
const admSeats = 'clear undo seat kick mute nophoto rename lock decide'.split(' ')
const guestSeats = 'peek join unjoin rescan move answer drop leave profile table'.split(' ')
const admChat = 'say hide unpost talk reply load done resolve'.split(' ')
const guestChat = 'say unsay dm load read typing quit invite call post bump unpost block report'.split(' ')
export const reads = ['qr', 'load', 'stats', 'logs', 'bans', 'peek']
export function run(s, { k, t, m, p }, now, site) {
  const admin = k === 'admin',
    u = identify(s, k, t, now),
    me = admin ? null : u,
    name = admin ? u?.name : ''
  check(typeof m === 'string' && p && typeof p === 'object' && !Array.isArray(p))
  if (admin) check(u, 'auth')
  else if (!['peek', 'join', 'unjoin', 'land'].includes(m)) check(me && me.left == null, 'gone')
  let out
  const before = s.next,
    nRooms = s.rooms.length,
    nMembers = s.members.length
  if ((admin ? admSeats : guestSeats).includes(m)) out = seat(s, me, admin, m, p, now)
  else if ((admin ? admChat : guestChat).includes(m)) out = chat(s, me, admin, name, m, p, now)
  else if (m.startsWith('game') || m === 'popup') out = action(s, me, admin, m, p, now)
  else if (m === 'push' && !p.sub) out = null
  else if (admin) out = manage(s, t, m, p, now, site)
  else if (m === 'pass') {
    const h = uuid()
    s.passes = s.passes.filter((x) => x.id !== me.id)
    s.passes.push({ h, id: me.id, until: now + 180000 })
    out = { h }
  } else if (m === 'land') {
    const pass = s.passes.find((x) => x.h === p.h && x.until > now),
      owner = s.members.find((x) => x.id === pass?.id && x.left == null)
    check(owner, 'gone')
    s.passes = s.passes.filter((x) => x !== pass)
    out = { token: owner.token }
  } else throw new Error('bad')
  if (admin && Object.hasOwn(operations, m)) log(s, name, m, now)
  if (!admin) {
    const d = s.today
    if (m === 'join' && out.me && s.members.length > nMembers) {
      const a = out.me
      d.guests++
      d[a.g === 'm' ? 'men' : 'women']++
      if (s.members.filter((x) => x.sid === a.sid).length === 1) {
        d.parties++
        d.byTable[a.t] = (d.byTable[a.t] || 0) + 1
      }
    }
    if (m === 'post') d.posts++
    if (s.next > before && ['say', 'dm', 'call'].includes(m)) {
      const k = out.m || out
      d.hours[(new Date(now).getUTCHours() + 9) % 24]++
      if (k.k === 'cheers') d.cheers++
      if (m === 'call') d.calls++
      else if (p.r === 'lobby') d.lobby++
      else {
        d.dmMsgs++
        if (s.rooms.length > nRooms) d.dms++
      }
    }
  }
  return out
}
export function log(s, who, m, at) {
  s.logs.unshift({ id: ++s.logId, at, who, what: operations[m], note: null })
  s.logs.length = Math.min(500, s.logs.length)
}
