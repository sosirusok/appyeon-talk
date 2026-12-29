const windows = { rps: 10000, quick: 6000, five: 10000, tap: 5000, draw: 0, minority: 12000 }
const hands = ['rock', 'paper', 'scissors']
const beats = { rock: 'paper', paper: 'scissors', scissors: 'rock' }
const display = 120000
const recruit = 120000

function fail(code = 'bad', at) {
  const e = new Error(code)
  if (at != null) e.at = at
  throw e
}

function checkInt(n, min, max) {
  if (!Number.isSafeInteger(n) || n < min || n > max) fail()
  return n
}

function checkId(id) {
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) fail()
  return id
}

function clean(raw, max, lines = false) {
  if (typeof raw !== 'string' || raw.length > max * 12 + 100) fail()
  let s = raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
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

// 32비트 범위를 균등하게 나눌 수 없는 나머지는 다시 뽑는다.
function random(n) {
  const range = 2 ** 32
  const stop = range - (range % n)
  const word = new Uint32Array(1)
  do crypto.getRandomValues(word)
  while (word[0] >= stop)
  return word[0] % n
}

function shuffle(list) {
  for (let i = list.length - 1; i > 0; --i) {
    const j = random(i + 1)
    ;[list[j], list[i]] = [list[i], list[j]]
  }
  return list
}

function limit(s, id, event, now) {
  const creating = event === 'gameCreate'
  const rows = (s.gameLimits ??= [])
  const old = rows.find((row) => row.id === id && row.creating === creating && row.until > now)
  if (!old) {
    rows.push({ id, creating, until: now + (creating ? 120000 : 15000), n: 1 })
  } else if (old.n >= (creating ? 8 : 14)) {
    fail('fast', Math.ceil((old.until - now) / 1000))
  } else old.n++
}

function error(s, m, now) {
  if (!m || m.left != null || m.hidden) return 'gone'
  if (m.device && s.bans?.some((b) => b.device === m.device && (b.until == null || b.until > now))) return 'banned'
  if (m.mute > now) return 'muted'
  if (s.conf.recheck > 0 && m.ok < now - s.conf.recheck * 3600000) return 'rescan'
}

function seated(room, m) {
  return room && room.k === 'dm' && !room.end && room.who.some((w) => w.id === m.id && !w.out)
}

function visible(s, g, m, rooms) {
  if (g.scope === 'lobby') return true
  if (!m || m.left != null) return false
  if (g.scope === 'table') return g.r === m.sid
  const room = rooms ? rooms.get(g.r) : s.rooms.find((r) => r.id === g.r)
  return seated(room, m) && room.open
}

function player(m) {
  return { id: m.id, t: m.t, nick: m.nick, active: true, played: false }
}

// 마감 전에는 입력 여부만 공개한다. 연타는 종료 후에만 공개한다.
function publicGame(g) {
  const { inputs, hand, ...game } = g
  game.winners = [...g.winners]
  game.players = g.players.map((p) => ({
    ...p,
    played: g.status === 'playing' ? g.kind !== 'tap' && Object.hasOwn(inputs, p.id) : p.played,
  }))
  return game
}

export function view(s, me, admin, now) {
  if (!admin && (!me || me.left != null)) return { games: [], popup: null }
  const rooms = !admin && s.games.some((g) => g.scope === 'room') ? new Map(s.rooms.map((r) => [r.id, r])) : null
  const games = s.games
    .filter((g) => (g.until > now || g.status === 'playing') && visible(s, g, admin ? null : me, rooms))
    .sort((a, b) => b.at - a.at)
    .map(publicGame)
  return { games, popup: s.popup?.until > now ? { ...s.popup } : null }
}

function create(s, me, p, now) {
  const kind = p.kind
  if (typeof kind !== 'string' || !Object.hasOwn(windows, kind)) fail()
  let scope = 'lobby',
    r = 'lobby',
    prize = '',
    count = 1
  if (me) {
    if (p.r === undefined) {
      scope = 'table'
      r = me.sid
    } else {
      scope = 'room'
      r = checkId(p.r)
      const room = s.rooms.find((x) => x.id === r)
      if (!seated(room, me)) fail('ended')
      if (!room.open) fail('wait')
    }
  } else {
    if (p.prize !== undefined) prize = clean(p.prize, 40)
    if (p.count !== undefined) count = checkInt(p.count, 1, 10)
  }
  const old = s.games.find((g) => g.scope === scope && g.r === r)
  if (old && (old.status === 'playing' || (old.status === 'waiting' && now < old.until))) fail('full')
  if (me) limit(s, me.id, 'gameCreate', now)
  const g = {
    id: crypto.randomUUID(),
    kind,
    scope,
    r,
    host: me?.id ?? null,
    prize,
    count,
    at: now,
    status: 'waiting',
    round: 0,
    start: 0,
    until: now + recruit,
    players: me ? [player(me)] : [],
    winners: [],
    inputs: {},
  }
  if (old) s.games.splice(s.games.indexOf(old), 1)
  s.games.unshift(g)
  return publicGame(g)
}

function cancel(g, now) {
  g.status = 'cancelled'
  g.until = now + display
  g.inputs = {}
  delete g.hand
}

function start(g, now) {
  g.status = 'playing'
  g.round++
  g.start = now + (g.kind === 'quick' ? 2000 + random(4001) : 3000)
  g.until = g.start + windows[g.kind]
  g.inputs = {}
  delete g.hand
  for (const p of g.players) {
    p.played = false
    delete p.score
    delete p.choice
  }
}

function play(g, me, p, now) {
  checkInt(p.round, 1, 5)
  if (![...hands, 'A', 'B', 'tap'].includes(p.choice)) fail()
  if (p.seq !== undefined) checkInt(p.seq, 1, Number.MAX_SAFE_INTEGER)
  if (
    g.status !== 'playing' ||
    now >= g.until ||
    p.round !== g.round ||
    !g.players.some((x) => x.id === me.id && x.active)
  )
    fail('ended')
  if (now < g.start) fail('wait')
  const input = g.inputs[me.id]
  if (g.kind === 'tap' && p.choice === 'tap' && p.seq !== undefined) {
    const sec = Math.floor((now - g.start) / 1000)
    const row = input ?? { taps: [], sec, n: 0 }
    if (row.taps.includes(p.seq) || sec < row.sec || (row.sec === sec && row.n >= 20)) fail('fast')
    row.n = sec === row.sec ? row.n + 1 : 1
    row.sec = sec
    row.taps.push(p.seq)
    g.inputs[me.id] = row
    return { accepted: row.taps.length }
  }
  if (!(
    (g.kind === 'rps' && hands.includes(p.choice)) ||
    (g.kind === 'minority' && ['A', 'B'].includes(p.choice)) ||
    (['quick', 'five'].includes(g.kind) && p.choice === 'tap')
  ))
    fail()
  if (input) fail('done')
  g.inputs[me.id] = { choice: p.choice, at: now }
  return { accepted: 1 }
}

function resolve(g, now) {
  const candidates = g.players.filter((p) => {
    if (!p.active) return false
    if (g.kind === 'draw') return true
    const row = g.inputs[p.id]
    if (!row) return false
    p.played = true
    if (g.kind === 'tap') p.score = row.taps.length
    else if (g.kind === 'quick' || g.kind === 'five') p.score = row.at - g.start
    else p.choice = row.choice
    return true
  })
  // 동점자끼리만 추첨이 적용되도록 먼저 섞고 안정 정렬한다.
  let result = shuffle(candidates)
  if (g.kind === 'rps' && (candidates.length || g.scope === 'lobby')) {
    g.house = g.hand ?? hands[random(hands.length)]
    const wins = candidates.filter((p) => p.choice === beats[g.house])
    const ties = candidates.filter((p) => p.choice === g.house)
    result = wins.length ? wins : ties.length ? ties : candidates
    if (result.length && g.round < 5 && (!wins.length || result.length > g.count)) {
      const next = new Set(result)
      for (const p of g.players) p.active = next.has(p)
      start(g, now)
      return
    }
  } else if (g.kind === 'minority') {
    const A = candidates.filter((p) => p.choice === 'A').length
    const B = candidates.length - A
    g.minority = { A, B }
    if (A && B && A !== B) result = candidates.filter((p) => p.choice === (A < B ? 'A' : 'B'))
  } else if (g.kind === 'quick') result.sort((a, b) => a.score - b.score)
  else if (g.kind === 'five') result.sort((a, b) => Math.abs(a.score - 5000) - Math.abs(b.score - 5000))
  else if (g.kind === 'tap') result.sort((a, b) => b.score - a.score)
  g.status = 'done'
  g.until = now + display
  g.winners = result.slice(0, g.count).map((p) => p.id)
  g.inputs = {}
  delete g.hand
}

function roster(s, g, members, now, rooms) {
  let changed = false
  const players = []
  for (const p of g.players) {
    const m = members.get(p.id)
    if (error(s, m, now) || !visible(s, g, m, rooms)) {
      delete g.inputs[p.id]
      changed = true
      continue
    }
    if (m.nick !== p.nick || m.t !== p.t) {
      p.nick = m.nick
      p.t = m.t
      changed = true
    }
    players.push(p)
  }
  if (changed) g.players = players
  return changed
}

export function advance(s, now) {
  let changed = false
  if (s.popup && s.popup.until <= now) {
    s.popup = null
    changed = true
  }
  if (s.gameLimits?.some((row) => row.until <= now)) {
    s.gameLimits = s.gameLimits.filter((row) => row.until > now)
    changed = true
  }
  if (!s.games.length) return changed
  const members = new Map(s.members.map((m) => [m.id, m]))
  const rooms = s.games.some((g) => g.scope === 'room') ? new Map(s.rooms.map((r) => [r.id, r])) : null
  const tables = s.games.some((g) => g.scope === 'table')
    ? new Set(s.members.filter((m) => m.left == null).map((m) => m.sid))
    : null
  for (let i = s.games.length - 1; i >= 0; --i) {
    const g = s.games[i]
    if (g.status === 'done' || g.status === 'cancelled') {
      if (g.until <= now) {
        s.games.splice(i, 1)
        changed = true
      }
      continue
    }
    const room = g.scope === 'room' && rooms.get(g.r)
    if (
      (g.scope === 'table' && !tables.has(g.r)) ||
      (g.scope === 'room' &&
        !(
          room?.k === 'dm' &&
          room.open &&
          !room.end &&
          room.who.some((w) => !w.out && members.has(w.id) && members.get(w.id).left == null)
        ))
    ) {
      s.games.splice(i, 1)
      changed = true
      continue
    }
    if (roster(s, g, members, now, rooms)) changed = true
    if (
      (g.host && !g.players.some((p) => p.id === g.host)) ||
      (g.status === 'playing' && !g.players.some((p) => p.active)) ||
      (g.status === 'waiting' && g.until <= now)
    ) {
      cancel(g, now)
      changed = true
    } else if (g.status === 'playing' && g.until <= now) {
      resolve(g, now)
      changed = true
    }
  }
  return changed
}

export function action(s, me, admin, method, p, now) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) fail()
  if (admin) {
    me = null
    if (
      s.conf.closedDay &&
      s.conf.closedDay === new Date(now + (9 - s.conf.reset) * 3600000).toISOString().slice(0, 10)
    )
      fail('closed')
  } else {
    const err = error(s, me, now)
    if (err) fail(err, me?.mute)
    if (method === 'popup' || method === 'gameHand') fail('auth')
  }
  if (method === 'popup') {
    const b = clean(p.b, 120, true)
    const seconds = p.seconds === undefined ? 30 : checkInt(p.seconds, 5, 120)
    s.popup = b ? { id: crypto.randomUUID(), b, at: now, until: now + seconds * 1000 } : null
    return s.popup
  }
  if (method === 'gameCreate') return create(s, me, p, now)
  if (!['gameJoin', 'gameLeave', 'gameStart', 'gameCancel', 'gamePlay', 'gameHand'].includes(method)) fail()
  const id = checkId(p.id)
  const g = s.games.find((x) => x.id === id)
  if (!g || !visible(s, g, me)) fail('missing')
  if (method === 'gameHand') {
    checkInt(p.round, 1, 5)
    if (!hands.includes(p.choice) || g.kind !== 'rps') fail()
    if (g.status !== 'playing' || g.round !== p.round || now >= g.until) fail('ended')
    if (g.hand !== undefined) fail('done')
    g.hand = p.choice
    return null
  }
  if (method === 'gamePlay') {
    if (!me) fail()
    return play(g, me, p, now)
  }
  if (now >= g.until || (g.status !== 'waiting' && !(g.status === 'playing' && method === 'gameCancel'))) fail('ended')
  if (method === 'gameJoin' || method === 'gameLeave') {
    if (!me) fail()
    const i = g.players.findIndex((x) => x.id === me.id)
    if (method === 'gameLeave' && g.host === me.id) fail()
    limit(s, me.id, method, now)
    if (method === 'gameJoin' && i < 0) g.players.push(player(me))
    if (method === 'gameLeave' && i >= 0) g.players.splice(i, 1)
  } else {
    if (g.host !== (me?.id ?? null)) fail('auth')
    if (method === 'gameStart') {
      roster(s, g, new Map(s.members.map((m) => [m.id, m])), now)
      if (g.players.length < (g.scope === 'lobby' ? 1 : 2)) fail('wait')
      start(g, now)
    } else cancel(g, now)
  }
  return publicGame(g)
}
