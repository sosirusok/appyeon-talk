import { Component, type CSSProperties, type ReactNode } from 'react';
import { reopen } from '../lib/again';
import { Burst } from './brand';

/** 외부 스타일시트 로드 실패에도 표시 가능한 지연 안내 */
export const Late = ({ after, title, text }: { after: string; title: string; text: string }) => (
  <div className="late" style={{ '--after': after } as CSSProperties}>
    <Burst />
    <p>
      <b>{title}</b>
      {text}
    </p>
    <a href="">다시 열기</a>
  </div>
);

export const Opening = () => <Late after="7s" title="아직 여는 중이에요" text="계속 이 화면이면 다시 열어 주세요." />;
export const Offline = () => <Late after="3s" title="연결하는 중이에요" text="와이파이나 데이터가 켜져 있는지 봐 주세요." />;

/** 렌더링 오류 대체 화면 */
export class Safe extends Component<{ children: ReactNode }, { bad: boolean }> {
  override state = { bad: false };
  static getDerivedStateFromError() {
    return { bad: true };
  }
  override componentDidCatch() {
    reopen();
  }
  override render() {
    return this.state.bad ? (
      <Late after="0.6s" title="화면이 멈췄어요" text="다시 열면 하던 대화가 그대로 있어요." />
    ) : (
      this.props.children
    );
  }
}
