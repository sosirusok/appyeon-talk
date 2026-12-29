import { seat as manageSeat, clean, mask, maskPhone } from './seats.mjs'
const MAX = { msg: 300, title: 34, people: 20, room: 8 }
const WHY = ['욕설·비방', '성적인 말', '불쾌한 사진', '도배·광고', '손님이 아닌 것 같음', '기타']
const label = (t, nick) => t + '테이블(' + nick + ')'

const uuid = () => crypto.randomUUID()
function fail(code = 'bad', at) {
  const e = new Error(code)
  if (at != null) e.at = at
  throw e
}
const number = (n, min = 1, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(n) && n >= min && n <= max ? n : fail()
function text(value, max, lines = false, empty = false) {
  if (typeof value !== 'string' || value.length > max * 12 + 100) fail()
  const b = clean(value, max, lines)
  if (!b && !empty) fail()
  return b
}
function limit(me, now, key, count, span) {
  const rates = (me.chatRates ??= {})
  const recent = (rates[key] ?? []).filter((at) => at > now - span)
  if (recent.length >= count) fail('fast', Math.ceil((recent[0] + span - now) / 1000))
  rates[key] = [...recent, now]
}
const member = (s, id) => s.members.find((m) => m.id === id)
function active(s, id) {
  const m = member(s, id)
  if (!m || m.left != null || m.hidden) fail('missing')
  return m
}
const blocked = (s, a, b) => a.blocks?.some((id) => id === b.id || (b.device && member(s, id)?.device === b.device))
const incompatible = (s, a, b) => blocked(s, a, b) || blocked(s, b, a)
const who = ({ id, t, nick, g, face, photo }) => ({ id, t, nick, g, face, photo: photo ?? null })
const seat = (r, id) => r.who.find((w) => w.id === id && !w.out)
const visible = (m, me) => !me || !m.who || !me.blocks?.includes(m.who.id)
function message(m, since = 0) {
  const { id, k, b, at, del, staff, cid, re } = m
  const out = { id, k, b: del ? '' : b, at, who: m.who ? who(m.who) : null }
  if (staff) out.staff = staff
  if (cid) out.cid = cid
  if (del) out.del = del
  else if (re && re.id > since) out.re = { id: re.id, n: re.n, b: re.b }
  return out
}
function history(s, r, me) {
  const since = r && me ? (seat(r, me.id)?.since ?? 0) : 0
  return (r ? r.messages : s.lobby).filter((m) => m.id > since && visible(m, me)).map((m) => message(m, since))
}
export function lobby(s, me, admin) {
  return history(s, null, admin ? null : me).slice(admin ? -80 : -60)
}

function getRoom(s, id, me, admin) {
  const r = s.rooms.find((v) => v.id === id)
  if (!r || !(admin ? r.k === 'staff' : seat(r, me.id))) fail(admin ? 'missing' : 'ended')
  return r
}
function snapshot(s, r, me, admin) {
  const { id, k, at, from, open, end } = r
  const people = r.who.map((w) => {
    const m = member(s, w.id)
    return { ...who(m || w), read: w.read || 0, out: !!w.out || m?.left != null }
  })
  const list = history(s, r, me).filter((m) => m.k !== 'info')
  const room = { id, k, at, from, open, end, who: people, last: list.at(-1) ?? null }
  if (admin) {
    const pending = r.ask ? list.filter((m) => m.id >= r.ask && m.who && !m.del) : []
    room.todo = Boolean(!r.end && r.todo && pending.length)
    room.ask = pending[0]?.id ?? null
    room.since = pending[0]?.at ?? null
    room.asks = pending.length ? pending.slice(-50).map((m) => m.b.slice(0, 140)) : null
  } else {
    const read = seat(r, me.id)?.read ?? 0
    room.unread = list.filter((m) => m.id > read && m.who?.id !== me.id && !m.del).length
  }
  return room
}
export function rooms(s, me, admin) {
  return s.rooms
    .filter((r) => (admin ? r.k === 'staff' : seat(r, me.id)))
    .sort((a, b) => b.at - a.at)
    .map((r) => snapshot(s, r, admin ? null : me, admin))
}

function append(s, r, m) {
  if (!r) {
    s.lobby.push(m)
    if (s.lobby.length > 400) s.lobby = s.lobby.slice(-400)
    return
  }
  r.at = m.at
  r.messages.push(m)
  if (r.messages.length > 120) r.messages = r.messages.slice(-120)
  const ids = s.rooms.flatMap((x) => x.messages.map((v) => v.id))
  if (ids.length > 650) {
    // 미처리 호출이 다른 방의 대화 때문에 사라지지 않도록 마지막 요청을 우선 보존한다.
    const pinned = new Set()
    for (const x of s.rooms) {
      if (!x.todo || !x.ask || x.end) continue
      const pending = x.messages.findLast((v) => v.id >= x.ask && v.who && !v.del)
      if (pending) pinned.add(pending.id)
    }
    const keep = new Set(ids.sort((a, b) => Number(pinned.has(b)) - Number(pinned.has(a)) || b - a).slice(0, 650))
    for (const x of s.rooms) x.messages = x.messages.filter((v) => keep.has(v.id))
  }
}
function joinRoom(r, m, since) {
  const w = { ...who(m), read: since, since, out: false }
  const old = r.who.find((v) => v.id === m.id)
  if (old) Object.assign(old, w)
  else r.who.push(w)
}
function leaveRoom(s, r, m, reason = 'left') {
  const w = seat(r, m.id)
  if (!w) return
  w.out = true
  const tables = new Set(
    r.who
      .filter((v) => !v.out)
      .map((v) => member(s, v.id)?.sid)
      .filter(Boolean),
  )
  if (tables.size < (r.k === 'dm' ? 2 : 1)) r.end = reason
  if (r.end && r.k === 'staff') r.todo = false
}
function connect(s, me, other, now) {
  const pair = other ? [me.id, other.id].sort().join(':') : 'staff:' + me.id
  let r = s.rooms.find((x) => x.pair === pair)
  if (other) {
    if (other.id === me.id || other.sid === me.sid) fail()
    if (incompatible(s, me, other) || (r && !seat(r, other.id))) fail('nodm')
    if (!r) {
      if (!other.dm || s.tables?.find((x) => x.no === other.t)?.quiet) fail('nodm')
      limit(me, now, 'dm', 10, 600000)
    }
  }
  if (!r) {
    r = {
      id: uuid(),
      k: other ? 'dm' : 'staff',
      pair,
      at: now,
      from: me.id,
      open: !other,
      end: null,
      who: [],
      messages: [],
      todo: false,
      ask: null,
      initial: 0,
    }
    joinRoom(r, me, 0)
    if (other) joinRoom(r, other, 0)
    s.rooms.push(r)
  } else if (!seat(r, me.id)) {
    joinRoom(r, me, other ? s.next : 0)
    r.end = null
  }
  return r
}
function filtered(s, b, global) {
  const result = mask(b, s.conf.words || [], s.conf.filter)
  return global && s.conf.phone ? maskPhone(result) : result
}
function send(s, me, admin, name, method, p, now) {
  const { cid } = p
  if (typeof cid !== 'string' || cid.length < 8 || cid.length > 40) fail()
  const k = admin ? 'staff' : method === 'call' ? 'call' : (p.k ?? 'text')
  if (!admin && method !== 'call' && !['text', 'cheers'].includes(k)) fail()
  const body = text(p.b, MAX.msg, true, k === 'cheers')
  const r =
    method === 'dm'
      ? connect(s, me, active(s, p.to), now)
      : method === 'call'
        ? connect(s, me, null, now)
        : method === 'say' && (admin || p.r === 'lobby')
          ? null
          : getRoom(s, p.r, me, admin)
  const result = (m) =>
    method === 'dm' || method === 'call' ? { room: snapshot(s, r, me, false), m: message(m) } : message(m)
  const old = history(s, r, me).find((m) => m.cid === cid && (admin ? m.staff === name : m.who?.id === me.id))
  if (old) return result(old)
  if (r?.end) fail('ended')
  if (!admin) {
    if (!r && s.conf.freeze) fail('frozen')
    if (r?.k !== 'staff') {
      if (me.mute > now) fail('muted', me.mute)
      if (s.conf.recheck > 0 && me.ok < now - s.conf.recheck * 3600000) fail('rescan')
    }
    if (!r && s.conf.slow && me.lobbyAt != null) {
      const wait = Math.ceil((me.lobbyAt + s.conf.slow * 1000 - now) / 1000)
      if (wait > 0) fail('slow', wait)
    }
    if (r && !r.open && r.from === me.id && r.initial >= s.conf.first) fail('wait')
    if (method === 'call') limit(me, now, 'call', 8, 300000)
    else limit(me, now, 'say', 8, 5300)
  }
  const b = k === 'cheers' ? '' : admin || k === 'call' ? body : filtered(s, body, !r)
  const msg = { id: ++s.next, at: now, who: admin ? null : who(me), k, cid, b }
  if (admin) msg.staff = name
  if (method === 'say' && !admin && p.re != null) {
    const id = number(p.re)
    const ref = history(s, r, me).find((m) => m.id === id)
    if (ref)
      msg.re = {
        id,
        n: ref.who ? label(ref.who.t, ref.who.nick) : '직원',
        b: ref.del ? '삭제된 메시지' : ref.k === 'cheers' ? '짠!' : [...ref.b].slice(0, 60).join(''),
      }
  }
  append(s, r, msg)
  if (r) {
    if (!admin) {
      seat(r, me.id).read = msg.id
      if (s.typing) s.typing = s.typing.filter((x) => x.who !== me.id)
      if (!r.open && me.id === r.from) r.initial++
      else r.open = true
    }
    if (r.k === 'staff') {
      r.todo = !admin
      r.ask = admin ? null : (r.ask ?? msg.id)
    }
  } else if (!admin) me.lobbyAt = now
  return result(msg)
}
function remove(s, me, admin, id) {
  number(id)
  const r = admin ? null : s.rooms.find((x) => x.messages.some((m) => m.id === id && m.who?.id === me.id))
  const list = r ? r.messages : s.lobby
  const m = list.find((x) => x.id === id)
  if (!m || m.del || (!admin && m.who?.id !== me.id)) return null
  m.b = ''
  m.del = admin ? 'staff' : 'self'
  delete m.re
  for (const q of list) if (q.re?.id === id) q.re.b = '삭제된 메시지'
  if (r?.k === 'staff' && r.todo) {
    r.ask = list.find((x) => x.id >= r.ask && x.who && !x.del)?.id ?? null
    r.todo = !!r.ask
  }
  return null
}
function board(s, me, method, p, now) {
  if (me.mute > now) fail('muted', me.mute)
  const old = s.posts.find((x) => x.t === me.t && x.until > now)
  let post
  if (method === 'bump') {
    if (!old) fail('missing')
    limit(me, now, 'bump', 3, 600000)
    post = { ...old }
  } else {
    const { m, f, want } = p
    if (number(m, 0, MAX.people) + number(f, 0, MAX.people) < 1 || !['m', 'f', 'any'].includes(want)) fail()
    const title = filtered(s, text(p.title, MAX.title), true)
    limit(me, now, 'post', 10, 600000)
    post = { id: old?.id ?? uuid(), t: me.t, by: who(me), m, f, want, title }
  }
  post.at = now
  post.until = now + s.conf.postMin * 60000
  s.posts = [post, ...s.posts.filter((x) => x.t !== me.t && x.until > now)]
  return post
}

function report(s, me, p, now) {
  if (!WHY.includes(p.why)) fail()
  let note = text(p.text ?? '', 200, true, true)
  let target = member(s, p.who),
    place = 'profile',
    ctx = []
  const msg = p.msg == null ? null : number(p.msg)
  if (p.r) {
    const r = p.r === 'lobby' ? null : getRoom(s, p.r, me, false)
    if (r && (r.k !== 'dm' || (!msg && !r.who.some((w) => w.id === p.who)))) fail()
    place = r ? 'dm' : 'lobby'
    const list = history(s, r, me)
    let index = list.length - 1
    if (msg) {
      index = list.findIndex((m) => m.id === msg)
      if (!list[index]?.who) fail('missing')
      target = list[index].who
    }
    ctx = list.slice(Math.max(0, index - 6), index + 3)
  } else if (p.post) {
    const post = s.posts.find((x) => x.id === p.post)
    if (!post) fail('missing')
    place = 'post'
    note = '모집글 "' + post.title + '"' + (note ? '\n' + note : '')
    target = post.by
  } else if (msg) fail()
  if (!target || target.id === me.id) fail()
  limit(me, now, 'report', 6, 600000)
  const id = uuid()
  const entry = { id, at: now, by: who(me), target: who(target), why: p.why, text: note, msg, ctx, place, done: null }
  const user = member(s, target.id)
  const devices = (s.reportDevices ??= {})
  if (user?.device) devices[id] = user.device
  s.reports.unshift(entry)
  if (s.reports.length > 120) {
    for (const x of s.reports.splice(120)) delete devices[x.id]
  }
  if (user) user.warn = new Set(s.reports.filter((x) => x.target?.id === user.id).map((x) => x.by.id)).size
  return null
}
function resolve(s, p, name, now) {
  const q = s.reports.find((x) => x.id === p.id)
  const act = text(p.act, 40)
  if (!q || q.done?.act === act) return null
  if (q.done && p.ban == null) fail('done')
  if (p.ban != null) {
    const ban = number(p.ban, 0, 8760)
    const device = s.reportDevices?.[q.id] || member(s, q.target?.id)?.device
    const user = device && s.members.find((x) => x.device === device)
    if (user) manageSeat(s, null, true, 'kick', { who: user.id, ban, by: name }, now)
    else if (device) {
      const until = ban ? now + ban * 3600000 : null
      const who = q.target ? label(q.target.t, q.target.nick) : '손님'
      if (!s.bans.some((b) => b.device === device && (!b.until || (until && b.until >= until)))) {
        s.bans.push({ id: uuid(), at: now, until, who, by: name, device })
      }
    }
  }
  q.done = { at: now, by: name, act }
  return null
}
function roomAction(s, me, method, p, now) {
  const r = getRoom(s, p.r, me, false)
  const w = seat(r, me.id)
  if (method === 'read') {
    if (number(p.id) <= s.next) w.read = Math.max(w.read || 0, p.id)
    return null
  }
  if (method === 'quit') {
    leaveRoom(s, r, me)
    return null
  }
  if (r.end) fail('ended')
  if (method === 'typing') {
    limit(me, now, 'typing', 4, 5500)
    s.typing = (s.typing || []).filter((x) => x.at > now - 5000 && x.who !== me.id)
    s.typing.push({ r: r.id, who: me.id, at: now })
    return null
  }
  if (method !== 'invite' || r.k !== 'dm') fail('ended')
  if (seat(r, p.who)) return null
  if (!r.open) fail('wait')
  if (r.who.filter((x) => !x.out).length >= MAX.room) fail('full')
  const peer = active(s, p.who)
  if (peer.sid !== me.sid) fail('missing')
  if (r.who.some((x) => !x.out && incompatible(s, peer, active(s, x.id)))) fail('nodm')
  joinRoom(r, peer, s.next)
  append(s, r, { id: ++s.next, who: null, at: now, k: 'info', b: peer.nick + '님이 들어왔어요' })
  return null
}
function block(s, me, p) {
  const other = member(s, p.who)
  if (!other || me.id === other.id || typeof p.on !== 'boolean') fail()
  const ids = s.members
    .filter((x) => x.id !== me.id && (x.id === other.id || (other.device && x.device === other.device)))
    .map((x) => x.id)
  me.blocks = (me.blocks || []).filter((id) => !ids.includes(id))
  if (p.on) {
    me.blocks.push(...ids)
    for (const r of s.rooms) {
      if (r.k === 'dm' && ids.some((id) => seat(r, id))) leaveRoom(s, r, me)
    }
  }
  return { blocks: [...me.blocks] }
}
export function chat(s, me, admin, name, method, p = {}, now = Date.now()) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) fail()
  if (admin) me = null
  else if (!me || me.left != null) fail('gone')
  if (method === 'load') {
    const r = p.r === 'lobby' ? null : getRoom(s, p.r, me, admin)
    const before = p.before == null ? Infinity : number(p.before)
    const all = history(s, r, me).filter((m) => m.id < before)
    const n = admin ? 60 : 40
    return { list: all.slice(-n), more: all.length > n }
  }
  if (method === 'say' || (admin ? method === 'reply' : method === 'dm' || method === 'call')) {
    return send(s, me, admin, name, method, p, now)
  }
  if (method === 'unpost') {
    s.posts = s.posts.filter((x) => (admin ? x.id !== p.id : x.t !== me.t))
    return null
  }
  if (admin) {
    switch (method) {
      case 'hide':
        return remove(s, null, true, p.id)
      case 'resolve':
        return resolve(s, p, name, now)
      case 'talk':
        return snapshot(s, connect(s, active(s, p.who), null, now), null, true)
      case 'done': {
        const r = getRoom(s, p.r, null, true)
        if (p.undo != null) {
          const ask = number(p.undo)
          if (!r.ask && !r.end && r.messages.some((m) => m.id === ask && m.who && !m.del)) {
            r.ask = ask
            r.todo = true
          }
        } else {
          r.todo = false
          r.ask = null
        }
        return null
      }
      default:
        fail()
    }
  }
  switch (method) {
    case 'unsay':
      return remove(s, me, false, p.id)
    case 'read':
    case 'typing':
    case 'quit':
    case 'invite':
      return roomAction(s, me, method, p, now)
    case 'block':
      return block(s, me, p)
    case 'post':
    case 'bump':
      return board(s, me, method, p, now)
    case 'report':
      return report(s, me, p, now)
    default:
      fail()
  }
}
