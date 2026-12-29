import type { CSSProperties } from 'react';
import { two } from '../../shared/rules';

export const Logo = ({ full }: { full?: boolean }) => (
  <span className="pill">
    <img src="/icon.svg" width="36" height="36" alt="" />
    <span>{full && '압편 '}테이블톡</span>
  </span>
);

/** 테이블 번호판 */
export const Plate = ({ n, size = 28, tone }: { n: number; size?: number; tone?: 'lemon' | 'ink' }) => (
  <span className={`plate g ${tone ?? ''}`} style={{ '--p': `${size}px` } as CSSProperties}>
    {two(n)}
  </span>
);

/** 성별 인원 표시. 7명 이상은 숫자 병기 */
export const Pips = ({ m, f }: { m: number; f: number }) => (
  <span className="pips" role="img" aria-label={`남자 ${m}명, 여자 ${f}명`}>
    {(['m', 'f'] as const).map((k) => {
      const n = k === 'm' ? m : f;
      if (m + f < 7) return Array.from({ length: n }, (_, i) => <u key={k + i} className={k} />);
      return (
        n > 0 && (
          <em key={k}>
            <u className={k} />
            {n}
          </em>
        )
      );
    })}
  </span>
);

export const Burst = () => <img src="/art/cheers.webp" className="burst" alt="짠!" />;
