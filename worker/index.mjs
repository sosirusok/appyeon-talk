import { DurableObject } from 'cloudflare:workers'
import { initial, tick, run, sync, identify, log, uuid, check, reads, self } from './store.mjs'
import { clean } from './seats.mjs'
import { changes } from './diff.mjs'

const json = (value) =>
  Response.json(value, { headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
const code = (e) =>
  /^(gone|auth|bad|muted|rescan|frozen|slow|fast|wait|ended|nodm|nick|word|full|locked|closed|entry|banned|nocode|missing|changed|done|setup)$/.test(
    e.message,
  )
    ? e.message
    : 'server'
const enc = new TextEncoder()
function equal(a, b) {
  if (!a || !b || typeof b !== 'string') return false
  let n = a.length ^ b.length
  for (let i = 0; i < 200; i++) n |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0)
  return !n
}
async function hash(text, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(text), 'PBKDF2', false, ['deriveBits'])
  const value = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: 100000, salt: enc.encode(salt) },
    key,
    256,
  )
  return btoa(String.fromCharCode(...new Uint8Array(value)))
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url)
    if (req.headers.has('Origin') && req.headers.get('Origin') !== url.origin)
      return new Response('Forbidden', { status: 403 })
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req)
    return env.STORE.get(env.STORE.idFromName('appyeon')).fetch(req)
  },
}
export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec('CREATE TABLE IF NOT EXISTS state (part INTEGER PRIMARY KEY, value BLOB NOT NULL)')
    this.sql.exec('CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, data BLOB NOT NULL)')
    const parts = [...this.sql.exec('SELECT value FROM state ORDER BY part')]
    const decoder = new TextDecoder()
    this.s = parts.length
      ? JSON.parse(parts.map((x) => decoder.decode(x.value, { stream: true })).join('') + decoder.decode())
      : initial(Date.now())
    this.rates = new Map()
    this.clients = new Map()
    this.lastBeat = 0
    if (!parts.length) this.save()
    this.maintain()
    this.plan()
  }
  plan() {
    const now = Date.now(),
      hour = 3600000
    const next =
      (Math.floor((now + (9 - this.s.conf.reset) * hour) / 86400000) + 1) * 86400000 - (9 - this.s.conf.reset) * hour
    this.ctx.storage.setAlarm(next + 1000)
  }
  alarm() {
    this.maintain()
    this.plan()
  }
  save() {
    const bytes = enc.encode(JSON.stringify(this.s)),
      step = 1500000
    this.ctx.storage.transactionSync(() => {
      for (let i = 0; i < bytes.length; i += step)
        this.sql.exec('INSERT OR REPLACE INTO state VALUES(?,?)', i, bytes.slice(i, i + step))
      this.sql.exec('DELETE FROM state WHERE part>=?', bytes.length)
    })
  }
  maintain() {
    const now = Date.now(),
      s = this.s
    let changed = false
    if (now - this.lastBeat > 20000) {
      this.lastBeat = now
      for (const [ws, c] of this.clients) {
        if (now - c.pong > 65000) {
          ws.close(1001, 'timeout')
          this.clients.delete(ws)
          continue
        }
        if (c.vis && c.k === 'guest') {
          const me = identify(s, c.k, c.t, now)
          if (me && me.left == null) {
            me.seen = now
            changed = true
          }
        }
        this.send(ws, ['h'])
      }
    }
    const day = s.day
    if (tick(s, now) || changed) {
      if (day !== s.day) this.sql.exec('DELETE FROM photos')
      s.seq++
      this.save()
      this.publish()
    }
  }
  limit(ip, op, max, period) {
    const key = ip + '|' + op,
      now = Date.now()
    let v = this.rates.get(key)
    if (!v || v.end < now) this.rates.set(key, (v = { end: now + period, n: 0 }))
    if (this.rates.size > 2000) for (const [k, v] of this.rates) if (v.end < now) this.rates.delete(k)
    check(++v.n <= max, 'fast')
  }
  send(ws, data) {
    try {
      ws.send(JSON.stringify(data))
    } catch {
      this.clients.delete(ws)
    }
  }
  publish(event) {
    for (const [ws, c] of this.clients) {
      if (!c.k) continue
      try {
        const { snap, bye } = sync(this.s, c.k, c.t, Date.now())
        if (bye) {
          if (!c.ended) this.send(ws, ['e', 0, 'bye', bye])
          c.ended = true
          if (!bye.undo) {
            this.clients.delete(ws)
            ws.close(4001, 'ended')
          }
          continue
        }
        const emit = (k, d) => this.send(ws, ['e', 0, k, d])
        if (c.ended) {
          emit('back', { sid: snap.me?.sid })
          c.ended = false
        } else if (!c.old) this.send(ws, ['snap', snap])
        else changes(c.old, snap, emit)
        if (event && (event.r === 'lobby' || snap.rooms.some((r) => r.id === event.r))) emit(event.kind, event)
        c.old = snap
      } catch {
        this.clients.delete(ws)
        ws.close(1011, 'sync')
      }
    }
  }
  async auth(q, ip) {
    let s = this.s,
      now = Date.now(),
      { m, p, t } = q
    check(this.env.ADMIN_PASSWORD?.length >= 12, 'setup')
    if (m === 'password') check(identify(s, 'admin', t, now), 'auth')
    this.limit(ip, 'auth', 12, 600000)
    const old = m === 'password' ? p.old : p.pw
    check(typeof old === 'string' && old.length <= 200 && old.length >= 1, 'auth')
    const saved = s.password
    if (saved) check(equal(saved.value, await hash(old, saved.salt)), 'auth')
    else check(equal(this.env.ADMIN_PASSWORD, old), 'auth')
    check(saved?.value === this.s.password?.value, 'auth')
    if (m === 'password') {
      check(typeof p.pw === 'string' && p.pw.length >= 12 && p.pw.length <= 200)
      const salt = uuid(),
        value = await hash(p.pw, salt)
      s = this.s
      const user = identify(s, 'admin', t, Date.now())
      check(user && this.s.password?.value === saved?.value, 'auth')
      s.password = { salt, value }
      s.admins = []
      log(s, user.name, m, now)
      this.save()
      setTimeout(() => this.publish(), 150)
      return null
    }
    s = this.s
    const name = clean(p.name, 8)
    check(name)
    const token = uuid()
    s.admins = [{ name, token, until: now + 30 * 86400000 }, ...s.admins.slice(0, 39)]
    log(s, name, m, now)
    this.save()
    return { name, token, desk: uuid() }
  }
  async rpc(q, ip, site) {
    const { m, p, k, t } = q
    check(k === 'guest' || k === 'admin')
    check(typeof m === 'string' && p && typeof p === 'object' && !Array.isArray(p))
    if (k === 'admin' && ['login', 'password'].includes(m)) return this.auth(q, ip)
    if (m === 'join' && this.s.conf.entry && !p.ticket && p.entry !== this.s.entryCode)
      this.limit(ip, 'pin', 10, 600000)
    if (m === 'join') this.limit(ip, 'join', 80, 60000)
    if (m === 'peek') this.limit(ip, 'peek', 180, 60000)
    const now = Date.now()
    if (reads.includes(m)) return run(this.s, q, now, site)
    const before = this.s,
      s = structuredClone(before)
    const result = run(s, q, now, site)
    let event
    if (['hide', 'unsay'].includes(m)) {
      const r = s.rooms.find((r) => r.messages.some((x) => x.id === p.id))?.id || 'lobby'
      event = { kind: 'del', r, id: p.id, by: m === 'hide' ? 'staff' : 'self' }
    }
    if (m === 'typing') {
      const sender = identify(s, k, t, now)
      const r = s.rooms.find((v) => v.id === p.r)
      if (r)
        for (const [ws, c] of this.clients) {
          const u = identify(s, c.k, c.t, now)
          if (
            c.k === 'guest' &&
            u &&
            u.left == null &&
            u.id !== sender.id &&
            r.who.some((w) => w.id === u.id && !w.out)
          )
            this.send(ws, ['e', 0, 'typing', { r: p.r, who: sender.id }])
        }
      this.s = s
      return result
    }
    s.seq++
    this.s = s
    try {
      this.save()
    } catch (e) {
      this.s = before
      throw e
    }
    if (m === 'closeDay') this.sql.exec('DELETE FROM photos')
    if (m === 'conf' && p.reset !== undefined) this.plan()
    if (m === 'nophoto' || m === 'profile' || m === 'kick')
      for (const u of before.members)
        if (u.photo && !s.members.some((x) => x.photo === u.photo && x.left == null))
          this.sql.exec('DELETE FROM photos WHERE id=?', u.photo)
    if (m !== 'gamePlay' || s.games.find((g) => g.id === p.id)?.kind !== 'tap') this.publish(event)
    return result
  }
  connect(ip, site) {
    this.limit(ip, 'socket', 600, 60000)
    const [client, ws] = Object.values(new WebSocketPair())
    const c = { pong: Date.now(), vis: true }
    ws.accept()
    this.clients.set(ws, c)
    if (!this.interval)
      this.interval = setInterval(() => {
        if (!this.clients.size) {
          clearInterval(this.interval)
          this.interval = null
          return
        }
        this.maintain()
      }, 300)
    const timer = setTimeout(() => {
      if (!c.k) {
        ws.close(4001, 'timeout')
        this.clients.delete(ws)
      }
    }, 8500)
    const end = () => {
      clearTimeout(timer)
      this.clients.delete(ws)
    }
    ws.addEventListener('close', end)
    ws.addEventListener('error', end)
    ws.addEventListener('message', async (ev) => {
      let id
      try {
        check(typeof ev.data === 'string' && ev.data.length < 16384)
        const [cmd, a, m, p] = JSON.parse(ev.data)
        if (cmd === 'hello' && !c.k) {
          clearTimeout(timer)
          const { k, t, vis } = a
          const u = identify(this.s, k, t, Date.now())
          if (!u || u.left != null) {
            const { bye } = sync(this.s, k, t, Date.now())
            if (!bye?.undo) {
              this.send(ws, ['bye', bye])
              ws.close(4001, 'session')
              end()
              return
            }
          }
          Object.assign(c, { k, t, vis: vis !== false })
          if (k === 'guest' && u && u.left == null) {
            u.seen = Date.now()
            u.hidden = false
          }
          this.publish()
          return
        }
        check(c.k, 'auth')
        if (cmd === 'h') {
          c.pong = Date.now()
          if (a) this.send(ws, ['h'])
          return
        }
        if (cmd === 'v') {
          c.vis = !!a
          return
        }
        check(cmd === 'r' && Number.isInteger(a) && !['login', 'join', 'peek', 'unjoin', 'land'].includes(m))
        id = a
        const result = await this.rpc({ k: c.k, t: c.t, m, p }, ip, site)
        if (id) this.send(ws, ['a', id, result])
      } catch (e) {
        if (id) this.send(ws, ['x', id, code(e), e.at])
        if (!c.k) {
          ws.close(4001, 'auth')
          end()
        }
      }
    })
    return new Response(null, { status: 101, webSocket: client })
  }
  async fetch(req) {
    const { pathname: path, origin } = new URL(req.url),
      ip = req.headers.get('CF-Connecting-IP') || 'local'
    try {
      this.maintain()
      if (path === '/api/health')
        return json(this.env.ADMIN_PASSWORD?.length >= 12 ? { ok: true } : { ok: false, need: ['ADMIN_PASSWORD'] })
      if (!this.env.ADMIN_PASSWORD || this.env.ADMIN_PASSWORD.length < 12) return json({ x: 'setup' })
      if (path === '/api/ws' && req.headers.get('Upgrade')?.toLowerCase() === 'websocket')
        return this.connect(ip, origin)
      if (req.method === 'GET' && path.startsWith('/api/photo/')) {
        const id = path.slice(11)
        if (!this.s.members.some((u) => u.left == null && u.photo === id)) return new Response(null, { status: 404 })
        const photo = [...this.sql.exec('SELECT data FROM photos WHERE id=?', id)][0]
        return photo
          ? new Response(photo.data, {
              headers: {
                'Content-Type': 'image/jpeg',
                'Cache-Control': 'private, no-store',
                'X-Content-Type-Options': 'nosniff',
              },
            })
          : new Response(null, { status: 404 })
      }
      check(req.method === 'POST')
      const len = Number(req.headers.get('Content-Length'))
      if (path === '/api/photo') {
        check(len > 0 && len < 400000 && req.headers.get('Content-Type') === 'image/jpeg')
        const data = await req.arrayBuffer()
        const me = identify(
          this.s,
          'guest',
          (req.headers.get('Authorization') || '').replace(/^Bearer /, ''),
          Date.now(),
        )
        check(me && me.left == null, 'gone')
        this.limit(me.id, 'photo', 8, 60000)
        check(new DataView(data).getUint16(0) === 65496 && data.byteLength === len)
        const id = uuid()
        if (me.photo) this.sql.exec('DELETE FROM photos WHERE id=?', me.photo)
        this.sql.exec('INSERT INTO photos VALUES(?,?)', id, data)
        me.photo = id
        this.s.seq++
        this.save()
        this.publish()
        return json({ a: self(me, Date.now()) })
      }
      check(len < 16384 && req.headers.get('Content-Type')?.includes('application/json'))
      check(len > 0)
      const raw = await req.text()
      check(raw.length <= 16384)
      const q = JSON.parse(raw)
      if (path === '/api/sync') {
        const u = identify(this.s, q.k, q.t, Date.now())
        if (u && q.k === 'guest' && q.vis) {
          u.seen = Date.now()
          u.hidden = false
        }
        return json({ a: sync(this.s, q.k, q.t, Date.now()) })
      }
      if (path === '/api/rpc') return json({ a: await this.rpc(q, ip, origin) })
      return new Response(null, { status: 404 })
    } catch (e) {
      return json({ x: code(e), at: e.at })
    }
  }
}
