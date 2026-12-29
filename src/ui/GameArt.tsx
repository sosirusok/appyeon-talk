import type { CSSProperties } from 'react';

export function GameArt({
  kind,
  size = 64,
  className = '',
  style,
}: {
  kind: string;
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <img
      className={'game-art ' + className}
      width={size}
      height={size}
      src={'/art/' + (kind === 'scissors' ? 'rps' : kind) + '.webp'}
      alt=""
      draggable={false}
      style={{ pointerEvents: 'none', objectFit: 'contain', flexShrink: 0, ...style }}
    />
  );
}
