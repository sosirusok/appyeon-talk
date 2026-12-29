import type { Msg } from '../../shared/types';

export interface Log {
  list: Msg[];
  /** 위로 더 읽을 글이 있는지 */
  more: boolean;
}

/** 새 메시지 병합 시 연속성이 끊긴 이전 구간 제외 */
export function merge(had: Log | undefined, got: Log, how: 'last' | 'older' | 'fresh'): Log {
  const old = had?.list ?? [];
  const ids = new Set(got.list.map((m) => m.id));
  const first = got.list[0]?.id;
  const end = got.list.at(-1)?.id ?? 0;
  const joined = how === 'older' || (how === 'last' && old.some((m) => m.id === first));
  // 미전송 메시지(음수 ID)는 하단 고정
  const rest = old.filter((m) => !ids.has(m.id) && (joined || m.id < 0 || m.id > end));
  const at = (m: Msg) => (m.id < 0 ? Infinity : m.id);
  const list = [...got.list, ...rest].sort((a, b) => at(a) - at(b) || b.id - a.id);
  return { list, more: how !== 'older' && joined && old[0]!.id !== first ? had!.more : got.more };
}
