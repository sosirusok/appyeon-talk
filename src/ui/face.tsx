import { memo } from 'react';
import type { Gender, Who } from '../../shared/types';
import { SexMark } from './icons';

export const FACES = 16;
export const randomFace = (except?: number) => {
  const n = Math.floor(Math.random() * (except === undefined ? FACES : FACES - 1));
  return except !== undefined && n >= except % FACES ? n + 1 : n;
};

export const Face = memo(function Face({ n }: { n: number }) {
  return <img className="character" src={'/art/face' + Math.abs(n % FACES) + '.webp'} draggable={false} alt="" />;
});

/** 성별 배지가 포함된 원형 프로필 */
export function Avatar({
  who,
  size = 42,
  on,
  sex = true,
}: {
  who: Pick<Who, 'g' | 'face' | 'photo'>;
  size?: number;
  on?: boolean;
  sex?: boolean;
}) {
  return (
    <span className="av" style={{ '--s': `${size}px` } as React.CSSProperties} data-off={on === false || undefined}>
      <i>
        <Face n={who.face} />
        {who.photo && <img src={`/api/photo/${who.photo}`} alt="" draggable={false} onError={(e) => e.currentTarget.remove()} />}
      </i>
      {sex && <Sex g={who.g} />}
    </span>
  );
}

export function Sex({ g }: { g: Gender }) {
  return (
    <b className={`sex ${g}`} role="img" aria-label={g === 'm' ? '남자' : '여자'}>
      <SexMark g={g} />
    </b>
  );
}
