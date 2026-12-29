const different = (a, b) => JSON.stringify(a) !== JSON.stringify(b)
export function changes(old, s, emit) {
  const admin = !!s.staff,
    pre = admin ? 'a.' : ''
  if (s.day !== old.day || (s.lobby.length === 0 && old.lobby.length > 0)) emit('reset', { at: s.now })
  if (different(s.conf, old.conf) || s.day !== old.day || s.code !== old.code)
    emit(pre + 'conf', admin ? { conf: s.conf, day: s.day, code: s.code } : s.conf)
  if (!admin && different(s.me, old.me)) emit('me', s.me)
  function diff(key, update, remove, field = 'id') {
    const left = new Map(old[key].map((v) => [v[field], v]))
    for (const v of s[key]) {
      const prev = left.get(v[field])
      if (different(prev, v)) update(v, prev)
      left.delete(v[field])
    }
    if (remove) for (const v of left.values()) remove(v)
  }
  diff(
    'tables',
    (v) => emit(pre + 'table', admin ? v : { no: v.no, s: v }),
    (v) => {
      if (!admin) emit('table', { no: v.no, s: null })
    },
    'no',
  )
  diff(
    'members',
    (v) => emit(pre + 'member', v),
    (v) => emit(pre + 'gone', { ids: [v.id] }),
  )
  diff(
    'posts',
    (v) => emit('post', v),
    (v) => emit('unpost', { id: v.id }),
  )
  if (admin) {
    diff('reports', (v) => emit('a.report', v))
    diff('handovers', (v) => emit('a.handover', v))
  } else {
    diff(
      'asks',
      (v) => emit('ask', v),
      (v) => emit('unask', { id: v.id }),
    )
    for (const id of s.blocks) if (!old.blocks.includes(id)) emit('block', { id })
  }
  diff(
    'rooms',
    (v, prev) => {
      if (!admin) emit('room', v)
      if (v.last && v.last.id > (prev?.last?.id || 0)) emit('msg', { r: v.id, m: v.last })
      if (admin) emit('a.room', v)
      else
        for (const person of v.who)
          if (person.read > (prev?.who.find((x) => x.id === person.id)?.read || 0))
            emit('read', { r: v.id, who: person.id, id: person.read })
    },
    (v) => {
      if (!admin) emit('unroom', { id: v.id })
    },
  )
  diff(
    'games',
    (v) => emit('game', v),
    (v) => emit('ungame', { id: v.id }),
  )
  if (different(s.popup, old.popup)) emit('popup', s.popup)
  const latest = old.lobby.at(-1)?.id || 0
  for (const m of s.lobby) if (m.id > latest) emit('msg', { r: 'lobby', m })
}
