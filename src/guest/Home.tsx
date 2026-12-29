import { Icon } from '../ui/icons';
import { Btn } from '../ui/kit';
import { Front } from './Entry';

/** iOS 홈 화면 앱의 알림 및 세션 연동 */
export function Home() {
  return (
    <Front
      sign={
        <div className="board scan">
          <Icon i="bell" />
          <span className="g">알림 켜기</span>
        </div>
      }
    >
      <div className="steps">
        <ol>
          <li>
            <b className="g">1</b>
            <span>
              사파리의 공유 버튼 <Icon i="share" /> 을 눌러요
              <small>안 보이면 점 세 개 버튼 안에 있어요</small>
            </span>
          </li>
          <li>
            <b className="g">2</b>
            <span>'홈 화면에 추가'를 골라요</span>
          </li>
          <li>
            <b className="g">3</b>
            <span>
              홈 화면에 생긴 테이블톡을 열어요
              <small>지금 자리 그대로 이어져요. 10분 안에 열어 주세요</small>
            </span>
          </li>
        </ol>
        <Btn big onClick={() => location.assign('/')}>
          채팅으로 돌아가기
        </Btn>
      </div>
    </Front>
  );
}
