import { chat } from './chat.mjs'

/** 비표시 문자, 방향 제어 문자, 과도한 결합 문자 제거. 이모지 조합 유지. */
export function clean(raw, max, lines = false) {
  if (typeof raw !== 'string') throw new Error('bad')
  let s = raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, ' ')
    .replace(
      /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B\u200C\u200E\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0]/g,
      '',
    )
    .replace(/(\p{M}{2})\p{M}+/gu, '$1')
  s = lines
    ? s
        .split('\n')
        .map((l) => l.replace(/\s+$/u, ''))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
    : s.replace(/\s+/gu, ' ')
  return [...s.trim()].slice(0, max).join('').trim()
}

const RESERVED = /직원|사장|매니저|관리자|운영자|스태프|스탭|알바|카운터|압편|admin|staff|manager/i

export function badNick(nick) {
  if (!/[\p{L}\p{N}\p{Emoji_Presentation}]/u.test(nick)) return 'short'
  if (RESERVED.test(nick.replace(/[\s._-]/g, ''))) return 'reserved'
  return null
}

// 일상 표현과 겹치는 단어는 매장별 금칙어로 관리
const SWEAR = [
  '[시씨씹쉬][0-9~!@#^&*._-]{0,3}[발빨벌팔]',
  'ㅅ[0-9~!@#^&*._-]{0,2}ㅂ',
  'ㅆ[0-9~!@#^&*._-]{0,2}ㅂ',
  '[병븅빙][0-9~!@#^&*._-]{0,3}신',
  'ㅂ[0-9~!@#^&*._-]{0,2}ㅅ',
  '개[0-9~!@#^&*._-]{0,2}[새세][끼키]',
  '지[0-9~!@#^&*._-]{0,2}랄',
  'ㅈ[0-9~!@#^&*._-]{0,2}ㄹ',
  '좆|존나|졸라',
  '니[ ]?[애에]미|느금마?',
  '창[녀년]|걸레[년놈]|[쌍썅]년|미친[년놈]',
  '섹[0-9~!@#^&*._-]{0,2}스',
  '강간|조건만남|원나잇',
]
const SAFE = /시발(점|역)|병신년|지랄탄/g

export function mask(text, extra, on) {
  const list = [
    ...(on ? SWEAR : []),
    ...extra
      .map((w) => w.trim())
      .filter(Boolean)
      .map(escape),
  ]
  if (!list.length) return text
  const keep = []
  const held = on ? text.replace(SAFE, (m) => `\u0001${keep.push(m) - 1}\u0002`) : text
  const out = held.replace(new RegExp(list.join('|'), 'giu'), (m) => '*'.repeat([...m].length))
  return out.replace(/\u0001(\d+)\u0002/g, (_, i) => keep[Number(i)] ?? '')
}

export function hasSwear(text, extra, on) {
  return mask(text, extra, on) !== text
}

function escape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 전체 채팅 전화번호 마스킹 */
export function maskPhone(text) {
  return text.replace(/(01[016789])([-. ]?)\d{3,4}([-. ]?)\d{4}(?!\d)/g, '$1-****-****')
}

const minute = 60000
const uuid = () => crypto.randomUUID()
const fail = (message = 'bad') => {
  throw new Error(message)
}
const check = (ok) => {
  if (!ok) fail()
}
const num = (v, max) => Number.isInteger(v) && v >= 0 && v <= max
const table = (s, no) => s.tables.find((t) => t.no === no) || fail()
const active = (s, sid) => s.members.filter((m) => sid && m.sid === sid && m.left == null)
const online = (m, now) => !m.hidden && m.seen >= now - 55000 && m.left == null
const who = ({ id, t, nick, g, face, photo }) => ({ id, t, nick, g, face, photo })
const self = (m) => ({ ...who(m), sid: m.sid, dm: m.dm, mute: m.mute, ok: m.ok, at: m.at, on: true })
const closed = (c, now) =>
  !!c.closedDay && c.closedDay === new Date(now + (9 - (c.reset ?? 8)) * 3600000).toISOString().slice(0, 10)
const pending = (h) => ['asking', 'claim', 'staff'].includes(h.state)
const matches = (h, sid) => h.kind === 'new' && h.sid === sid && pending(h)
const ticket = (s, h) => s.seatTickets[h.id]
function ban(s, device, now) {
  return s.bans.reduce(
    (v, b) =>
      b.device === device && (b.until == null || b.until > now)
        ? Math.max(v || 0, b.until ?? Number.MAX_SAFE_INTEGER)
        : v,
    null,
  )
}
function rate(m, key, limit, span, now) {
  const rates = (m.seatRates ??= {})
  const recent = (rates[key] ?? []).filter((at) => at > now - span * minute)
  if (recent.length >= limit) {
    const err = new Error('fast')
    err.at = Math.ceil((recent[0] + span * minute - now) / 1000)
    throw err
  }
  rates[key] = [...recent, now]
}
function party(s, t, device, now) {
  const group = active(s, t.sid).sort((a, b) => +!!a.hidden - +!!b.hidden)
  return group.length
    ? {
        sid: t.sid,
        at: t.at,
        seen: Math.max(...group.map((m) => m.seen)),
        mine: group.some((m) => m.device === device),
        who: group.map((m) => ({ ...who(m), on: online(m, now) })),
      }
    : null
}
function nickname(s, raw) {
  const nick = clean(raw, 8)
  if (badNick(nick) || hasSwear(nick, s.conf.words || [], s.conf.filter)) fail('word')
  return nick
}
function unique(group, name, force = false) {
  if (!force && !group.some((x) => x.nick === name)) return name
  for (let i = force ? 1 : 2; ; i++) {
    const nick = [...name].slice(0, 8 - String(i).length).join('') + i
    if (!group.some((x) => x.nick === nick)) return nick
  }
}
function refresh(s, m) {
  for (const r of s.rooms) for (const x of r.who) if (x.id === m.id) Object.assign(x, who(m))
  for (const p of s.posts) if (p.by.id === m.id) Object.assign(p, { by: who(m), t: m.t })
}
export function asks(s, me) {
  if (!me || me.left != null) return []
  const result = []
  for (const h of s.handovers) {
    if (h.no !== me.t || !pending(h)) continue
    if (
      h.kind === 'back'
        ? h.kick || h.mode !== 'with'
        : h.sid !== me.sid || h.state === 'staff' || result.some((x) => x.k !== 'mate')
    )
      continue
    result.push({
      id: h.id,
      no: h.no,
      until: h.until,
      k: h.kind === 'back' ? 'mate' : h.state === 'asking' ? 'here' : 'scan',
      who: { nick: h.nick, g: h.g, face: ticket(s, h).face },
    })
  }
  return result
}
export function bye(s, me, now) {
  if (!me) return { why: 'unknown' }
  const { t, nick, at, why } = me
  const out = { why: why || 'unknown' }
  const undo = s.seatHistory?.[me.sid]?.undo
  if (why === 'staff' && undo > now) out.undo = undo
  if (why === 'ban') out.until = ban(s, me.device, now) ?? undefined
  const tables = new Set()
  let msgs = 0,
    cheers = 0
  function count(list) {
    for (const m of list)
      if (m.who?.id === me.id) {
        if (m.k === 'text') msgs++
        if (m.k === 'cheers') cheers++
      }
  }
  count(s.lobby)
  for (const r of s.rooms)
    if (r.who.some((x) => x.id === me.id)) {
      count(r.messages)
      if (r.open) for (const x of r.who) if (x.t !== t) tables.add(x.t)
    }
  out.receipt = {
    t,
    nick,
    at,
    mins: Math.max(1, Math.round(((me.left ?? now) - at) / minute)),
    msgs,
    cheers,
    tables: tables.size,
  }
  return out
}
function finish(s, h, state, now, auto = false) {
  if (!pending(h)) return
  h.state = state
  h.auto = auto
  Object.assign(ticket(s, h), { done: now, goal: table(s, h.no).sid })
}
function withdraw(s, device, now) {
  for (const h of s.handovers) if (pending(h) && ticket(s, h).device === device) finish(s, h, 'cancel', now)
}
function confirm(s, sid, now, proof) {
  let both = false
  for (const h of s.handovers)
    if (matches(h, sid) && (h.state === 'asking' || (proof && h.state === 'claim'))) {
      h.state = proof ? 'staff' : 'claim'
      h.until = now + minute * (proof ? 10 : 1)
      both = true
    }
  return both
}
function vacate(s, t, now, auto) {
  const sid = t.sid
  Object.assign(t, { sid: null, at: 0, line: '', quiet: false })
  for (const h of s.handovers) {
    if (matches(h, sid)) finish(s, h, 'clear', now, auto)
    else if (h.no === t.no && h.kind === 'back' && pending(h)) h.mode = 'new'
  }
}
function exitRooms(s, m, now, why) {
  m.left = now
  m.why = why
  const removed = []
  for (const r of s.rooms) {
    const x = r.who.find((x) => x.id === m.id && !x.out)
    if (!x) continue
    x.out = true
    removed.push(r.id)
    if (!r.end && new Set(r.who.filter((x) => !x.out).map((x) => x.t)).size < (r.k === 'staff' ? 1 : 2)) r.end = 'gone'
  }
  return removed
}
function close(s, t, why, now, auto = false) {
  if (!t.sid) return
  const { sid, no, line, quiet, at } = t
  const seats = active(s, sid).map((m) => ({ id: m.id, rooms: exitRooms(s, m, now, why) }))
  const posts = s.posts.filter((p) => p.t === no)
  s.posts = s.posts.filter((p) => p.t !== no)
  if (['staff', 'replaced', 'idle', 'kick'].includes(why))
    s.seatHistory[sid] = { no, line, quiet, at, seats, posts, undo: why === 'staff' ? now + minute : 0, closed: now }
  vacate(s, t, now, auto)
}
function leave(s, m, why, now) {
  if (m.left != null) return
  const heir = active(s, m.sid).find((x) => x !== m)
  if (!heir) return close(s, table(s, m.t), why, now, true)
  exitRooms(s, m, now, why)
  for (const p of s.posts) if (p.by.id === m.id) p.by = who(heir)
}
// 퇴장 시점의 일행과 해당 일행이 참여 중이던 방만 복구한다.
function restore(s, sid, now, late) {
  const a = s.seatHistory[sid]
  if (!a || (!late && a.undo <= now)) {
    if (late) return
    fail('missing')
  }
  const t = table(s, a.no)
  if (t.sid) fail('full')
  for (const old of a.seats) {
    const m = s.members.find((x) => x.id === old.id)
    if (
      !m ||
      m.left !== a.closed ||
      m.why === 'self' ||
      ban(s, m.device, now) ||
      s.members.some((x) => x.device === m.device && x.left == null)
    )
      continue
    Object.assign(m, { left: null, why: null, hidden: late, seen: late ? now - 2 * 60 * minute : now })
    for (const r of s.rooms)
      if (old.rooms.includes(r.id)) {
        const x = r.who.find((x) => x.id === m.id)
        if (x) x.out = false
        if (r.end === 'gone' && new Set(r.who.filter((x) => !x.out).map((x) => x.t)).size >= (r.k === 'staff' ? 1 : 2))
          r.end = null
      }
  }
  const group = active(s, sid)
  if (!group.length) {
    if (late) return
    fail('missing')
  }
  Object.assign(t, { sid, at: a.at, line: a.line, quiet: a.quiet })
  for (const p of a.posts) if (p.until > now && group.some((m) => m.id === p.by.id)) s.posts.push(p)
  delete s.seatHistory[sid]
}
function relocate(s, from, to, one, now) {
  const old = active(s, from.sid),
    group = active(s, to.sid)
  if (!old.length) fail('missing')
  const all = !one || old.length === 1
  const moved = all ? old : [one]
  if (group.filter((x) => !x.hidden).length + moved.length > 12) fail('full')
  if (all) {
    if (to.sid) s.posts = s.posts.filter((p) => p.t !== from.no)
    else Object.assign(to, { sid: from.sid, at: from.at, line: from.line, quiet: from.quiet })
    vacate(s, from, now, false)
  } else {
    if (!to.sid) Object.assign(to, { sid: uuid(), at: now })
    for (const p of s.posts) if (p.by.id === one.id) p.by = who(old.find((m) => m !== one))
  }
  for (const m of moved) {
    Object.assign(m, { sid: to.sid, t: to.no, nick: unique(group, m.nick) })
    group.push(m)
    refresh(s, m)
    withdraw(s, m.device, now)
  }
}
function waiting(s, h) {
  const { until, state, kind, mode, kick } = h
  return { wait: { ticket: ticket(s, h).secret, until, state, kind, mode, kick } }
}
// 공개된 요청 ID와 입장용 비밀값은 분리한다. 승인된 기기와 대상 일행이 모두 일치해야 한다.
function turn(s, t, p, now) {
  const { no, sid } = t
  const { nick, g, face, device } = p
  if (p.ticket !== undefined) {
    const h = s.handovers.find((x) => x.no === no && ticket(s, x).secret === p.ticket)
    if (!h) fail('missing')
    const a = ticket(s, h)
    if (
      a.device !== device ||
      h.state === 'cancel' ||
      a.nick !== nick ||
      a.g !== g ||
      a.face !== face ||
      h.at < now - 40 * minute
    )
      fail('missing')
    if (h.state === 'stay') return { stay: h.kind }
    if (pending(h)) return waiting(s, h)
    if (a.done < now - 10 * minute || h.state !== 'clear') fail('missing')
    if (a.used) {
      if (!active(s, sid).some((m) => m.device === device && m.id === a.used)) fail('missing')
      return null
    }
    if (a.goal !== sid) {
      const mate = s.handovers.some(
        (x) =>
          x.sid === h.sid &&
          x.kind === h.kind &&
          x.state === 'clear' &&
          active(s, sid).some((m) => m.id === ticket(s, x).used),
      )
      if (a.goal || !mate) fail('missing')
    }
    return null
  }
  const was = s.members.findLast((m) => m.device === device)
  const back = was && was.t === no && was.left != null && ['staff', 'kick', 'replaced', 'idle'].includes(was.why)
  const kind = back ? 'back' : 'new'
  const source = back ? was.sid : sid
  const mode = back && sid && (p.mode === 'with' || sid === source) ? 'with' : 'new'
  const item = s.handovers.find(
    (x) => pending(x) && x.sid === source && x.no === no && x.kind === kind && ticket(s, x).device === device,
  )
  if (
    item &&
    item.nick === nick &&
    item.g === g &&
    ticket(s, item).face === face &&
    item.mode === mode &&
    (back || p.mode === 'new')
  )
    return waiting(s, item)
  withdraw(s, device, now)
  const recent = s.handovers.filter(
    (x) =>
      x.kind === kind && x.sid === source && x.state === 'stay' && ticket(s, x).done > now - (back ? 30 : 10) * minute,
  )
  let state = 'staff',
    until = now + 30 * minute
  if (back) {
    if (recent.filter((x) => ticket(s, x).device === device).length >= 3) return { stay: 'back' }
  } else {
    if (!sid) return null
    if (p.mode === 'with') {
      confirm(s, sid, now, true)
      return null
    }
    if (p.deny && p.deny !== sid && t.at > now - 10 * minute) return null
    if (!active(s, sid).some((m) => !m.hidden && m.device !== device)) {
      close(s, t, 'replaced', now, true)
      return null
    }
    const match = s.handovers.find((x) => matches(x, sid))
    state = match?.state ?? (recent.length ? 'staff' : 'asking')
    until = match?.until ?? now + (recent.length ? 10 * minute : s.conf.ask * 1000)
  }
  const h = {
    id: uuid(),
    sid: source,
    no,
    at: now,
    until,
    kind,
    mode,
    state,
    kick: !!back && was.why === 'kick',
    auto: false,
    left: back ? was.left : null,
    nick,
    g,
  }
  s.seatTickets[h.id] = { secret: uuid(), device, face, nick, g }
  s.handovers.push(h)
  return waiting(s, h)
}
function consume(s, p, m) {
  if (p.ticket) {
    const a = Object.values(s.seatTickets).find((a) => a.secret === p.ticket)
    if (a) a.used = m.id
  }
}
function join(s, t, p, now) {
  const c = s.conf
  check((p.g === 'f' || p.g === 'm') && num(p.face, 9999) && ['with', 'new'].includes(p.mode))
  if (t.lock) fail('locked')
  if (closed(c, now)) fail('closed')
  const until = ban(s, p.device, now)
  if (until) throw Object.assign(new Error('banned'), { at: until })
  if (c.entry && p.ticket === undefined && (!s.entryCode || p.entry !== s.entryCode)) fail('entry')
  const nick = nickname(s, p.nick)
  const result = turn(s, t, { ...p, nick }, now)
  if (result) return result
  const prev = s.members.filter((m) => m.device === p.device)
  let m = prev.find((x) => x.sid === t.sid && x.left == null)
  const group = active(s, t.sid)
  const dup = group.find((x) => x !== m && x.nick === nick)
  if (dup && !dup.hidden) fail('nick')
  if (!m && group.filter((x) => !x.hidden).length >= 12) fail('full')
  if (dup) dup.nick = unique(group, nick)
  for (const x of prev) if (x !== m && x.left == null) leave(s, x, 'self', now)
  withdraw(s, p.device, now)
  if (!m) {
    const first = !t.sid
    if (first) Object.assign(t, { sid: uuid(), at: now })
    const old = prev.at(-1)
    m = {
      id: uuid(),
      sid: t.sid,
      t: t.no,
      photo: null,
      dm: true,
      mute: old?.mute ?? null,
      at: now,
      device: p.device,
      blocks: [...(old?.blocks ?? [])],
      left: null,
      why: null,
    }
    s.members.push(m)
    for (const x of s.members)
      if (prev.some((o) => x.blocks.includes(o.id)) && !x.blocks.includes(m.id)) x.blocks.push(m.id)
    Object.assign(m, { g: p.g, face: p.face, nick })
    if (first) s.lobby.push({ id: ++s.next, k: 'enter', who: who(m), b: '', at: now })
  }
  Object.assign(m, { g: p.g, face: p.face, nick, ok: now, seen: now, hidden: false, token: uuid() })
  consume(s, p, m)
  refresh(s, m)
  return { token: m.token, me: self(m) }
}
function init(s) {
  s.seatTickets ??= {}
  s.seatHistory ??= {}
}
export function tickSeats(s, now) {
  init(s)
  let changed = false
  for (const h of s.handovers) {
    if (!pending(h) || h.until > now) continue
    changed = true
    const t = table(s, h.no)
    if (h.kind === 'back') finish(s, h, 'cancel', now, true)
    else if (h.state === 'staff') finish(s, h, 'stay', now, true)
    else if (h.sid === t.sid) close(s, t, 'replaced', now, true)
    else finish(s, h, 'clear', now, true)
  }
  s.handovers = s.handovers.filter((h) => {
    if (pending(h) || h.at >= now - 40 * minute || ticket(s, h)?.done > now - 30 * minute) return true
    delete s.seatTickets[h.id]
    changed = true
    return false
  })
  for (const t of s.tables)
    if (t.sid) {
      const group = active(s, t.sid)
      for (const m of group) {
        const hidden = m.seen < now - s.conf.idle * minute
        if (!!m.hidden !== hidden) {
          m.hidden = hidden
          changed = true
        }
      }
      if (group.some((m) => !m.hidden)) continue
      if (s.posts.some((p) => p.t === t.no)) {
        s.posts = s.posts.filter((p) => p.t !== t.no)
        changed = true
      }
      if (group.every((m) => m.seen <= now - 180 * minute)) {
        close(s, t, 'idle', now, true)
        changed = true
      }
    }
  for (const [sid, a] of Object.entries(s.seatHistory))
    if (a.closed < now - 24 * 60 * minute) {
      delete s.seatHistory[sid]
      changed = true
    }
  return changed
}
function manage(s, method, p, now) {
  if (method === 'clear') {
    const t = table(s, p.no)
    const undo = s.seatHistory[p.sid]?.undo
    if (undo > now) return { sid: p.sid, undo }
    if (!t.sid || t.sid !== p.sid) fail('changed')
    close(s, t, 'staff', now, false)
    return { sid: p.sid, undo: now + minute }
  }
  if (method === 'undo') {
    check(typeof p.sid === 'string' && !!p.sid)
    if (!s.tables.some((t) => t.sid === p.sid)) restore(s, p.sid, now, false)
  } else if (method === 'lock') {
    check(typeof p.lock === 'boolean')
    table(s, p.no).lock = p.lock
  } else if (method === 'seat') {
    const from = table(s, p.from),
      to = table(s, p.to)
    if (from === to) fail()
    if (!from.sid || from.sid !== p.sid || to.sid !== p.into) fail('changed')
    relocate(s, from, to, null, now)
  } else if (method === 'decide') {
    check(typeof p.clear === 'boolean')
    const h = s.handovers.find((x) => x.id === p.id)
    const state = p.clear ? 'clear' : 'stay'
    if (!h || h.state === 'cancel') fail('missing')
    if (!pending(h)) return h.state === state ? null : fail('done')
    const t = table(s, h.no)
    if (h.kind === 'new') {
      if (t.sid !== h.sid) fail('changed')
      if (p.clear) close(s, t, 'replaced', now, false)
      else for (const o of s.handovers) if (matches(o, h.sid)) finish(s, o, state, now)
    } else {
      if (p.clear && h.mode === 'new') {
        if (p.cur !== undefined && t.sid !== p.cur) fail('changed')
        if (t.sid) close(s, t, 'replaced', now, false)
        restore(s, h.sid, now, true)
      }
      for (const o of s.handovers)
        if (o.kind === 'back' && o.sid === h.sid && o.mode === h.mode && o.kick === h.kick) finish(s, o, state, now)
    }
  } else {
    const m = s.members.find((x) => x.id === p.who)
    if (!m) fail('missing')
    if (method === 'mute') {
      check(num(p.min, 1440))
      m.mute = p.min ? Math.max(m.mute || 0, now + p.min * minute) : null
    } else if (method === 'nophoto') {
      m.photo = null
      refresh(s, m)
    } else if (method === 'rename') {
      m.nick = unique(active(s, m.sid), '손님', true)
      refresh(s, m)
    } else if (method === 'kick') {
      if (p.ban !== undefined) {
        check(num(p.ban, 8760))
        const until = p.ban ? now + p.ban * 3600000 : null
        if ((ban(s, m.device, now) || 0) < (until ?? Number.MAX_SAFE_INTEGER))
          s.bans.push({
            id: uuid(),
            at: now,
            until,
            who: m.t + '테이블(' + m.nick + ')',
            by: clean(p.by || '직원', 20),
            device: m.device,
          })
        for (const x of s.members) if (x.device === m.device) leave(s, x, 'ban', now)
      } else leave(s, m, 'kick', now)
      withdraw(s, m.device, now)
    } else fail()
  }
  return null
}
export function seat(s, me, admin, method, p, now) {
  init(s)
  check(p && typeof p === 'object' && !Array.isArray(p))
  if (admin === true) return manage(s, method, p, now)
  if (method === 'unjoin') {
    check(typeof p.ticket === 'string')
    for (const h of s.handovers) if (ticket(s, h).secret === p.ticket) finish(s, h, 'cancel', now)
    return null
  }
  if (['join', 'peek', 'rescan', 'move'].includes(method)) {
    check(typeof p.code === 'string' && p.code.length >= 4 && p.code.length <= 40)
    const t = s.tables.find((x) => x.code === p.code)
    if (!t) fail('nocode')
    if (method === 'peek' || method === 'join') {
      check(typeof p.device === 'string' && p.device.length >= 16 && p.device.length <= 64)
      if (method === 'join') return join(s, t, p, now)
      const c = s.conf
      return {
        now,
        no: t.no,
        shop: c.shop,
        branch: c.branch,
        lock: t.lock,
        closed: closed(c, now),
        code: c.entry,
        party: party(s, t, p.device, now),
        ban: ban(s, p.device, now),
      }
    }
    if (!me || me.left != null) fail('gone')
    if (method === 'rescan') {
      if (t.no !== me.t) return { same: false, no: t.no, lock: t.lock, party: party(s, t, null, now) }
      Object.assign(me, { ok: now, seen: now, hidden: false })
      return { same: true, ok: now, both: confirm(s, me.sid, now, true) }
    }
    check(typeof p.all === 'boolean' && (p.mode === undefined || ['with', 'new'].includes(p.mode)))
    if (t.lock) fail('locked')
    if (t.no === me.t) return { t: t.no }
    if (!p.ticket) rate(me, 'move', 10, 10, now)
    const result = turn(
      s,
      t,
      { ...p, mode: p.mode ?? 'with', device: me.device, nick: me.nick, g: me.g, face: me.face },
      now,
    )
    if (result) {
      if (result.wait && result.wait.state !== 'staff')
        for (const h of s.handovers)
          if (matches(h, me.sid) && h.state !== 'staff') h.until = Math.max(h.until, now + 10000)
      return result
    }
    relocate(s, table(s, me.t), t, p.all ? null : me, now)
    me.ok = now
    consume(s, p, me)
    return { t: t.no }
  }
  if (!me || me.left != null) fail('gone')
  const t = table(s, me.t)
  if (method === 'leave') {
    withdraw(s, me.device, now)
    leave(s, me, 'self', now)
    return bye(s, me, now)
  }
  if (method === 'answer') {
    check(['here', 'mate', 'left', 'no'].includes(p.as))
    const h = s.handovers.find((x) => x.id === p.id && x.no === me.t && pending(x))
    if (!h) return null
    if (h.kind === 'new' && h.sid === me.sid) {
      if (p.as === 'left') {
        if (active(s, me.sid).some((x) => x !== me && online(x, now))) leave(s, me, 'self', now)
        else close(s, t, 'self', now, true)
      } else if (p.as === 'here') confirm(s, me.sid, now, false)
      else if (p.as === 'mate') for (const o of s.handovers) if (matches(o, me.sid)) finish(s, o, 'clear', now)
    } else if (h.kind === 'back' && h.mode === 'with' && !h.kick) finish(s, h, p.as === 'mate' ? 'clear' : 'stay', now)
    return null
  }
  if (method === 'drop') {
    rate(me, 'drop', 12, 10, now)
    const x = active(s, me.sid).find((m) => m.id === p.who && m !== me)
    if (!x) fail('missing')
    const out = x.seen < now - 3 * minute
    if (out) leave(s, x, 'replaced', now)
    else chat(s, me, false, '', 'call', { b: '우리 테이블에 모르는 사람이 있어요: ' + x.nick, cid: uuid() }, now)
    return { out }
  }
  if (method === 'table') {
    rate(me, 'table', 20, 10, now)
    if (me.mute > now) fail('muted')
    if (p.quiet !== undefined) {
      check(typeof p.quiet === 'boolean')
      t.quiet = p.quiet
    }
    if (p.line !== undefined) {
      const line = mask(clean(p.line, 24), s.conf.words || [], s.conf.filter)
      t.line = s.conf.phone ? maskPhone(line) : line
    }
    return null
  }
  if (method === 'profile') {
    if (p.nick !== undefined) {
      rate(me, 'nick', 6, 30, now)
      const nick = nickname(s, p.nick)
      if (active(s, me.sid).some((x) => x !== me && x.nick === nick)) fail('nick')
      me.nick = nick
    }
    if (p.g !== undefined) {
      check(['f', 'm'].includes(p.g) && me.at > now - 10 * minute)
      me.g = p.g
    }
    if (p.dm !== undefined) {
      check(typeof p.dm === 'boolean')
      me.dm = p.dm
    }
    if (p.face !== undefined) {
      check(num(p.face, 9999))
      me.face = p.face
    }
    if (p.photo !== undefined) {
      check(p.photo === null)
      me.photo = null
    }
    refresh(s, me)
    return self(me)
  }
  fail()
}
