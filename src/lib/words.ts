import { ApiError } from './net';

/** 오류 코드별 안내 문구 */
export function why(e: unknown): string {
  const code = e instanceof ApiError ? e.code : 'server';
  const at = e instanceof ApiError ? e.at : undefined;
  switch (code) {
    case 'net':
      return '인터넷이 잠깐 끊겼어요';
    case 'photo':
      return '이 사진은 열 수 없어요. 다른 사진으로 해 주세요';
    case 'push':
      return '이 브라우저에서는 알림을 켤 수 없어요';
    case 'gone':
      return '이미 퇴장한 자리예요';
    case 'muted':
      return '채팅 전송이 잠시 제한됐어요';
    case 'rescan':
      return '테이블 QR을 다시 찍어 주세요';
    case 'frozen':
      return '지금은 직원만 쓸 수 있어요';
    case 'slow':
      return `${at ?? 1}초 뒤에 보낼 수 있어요`;
    case 'fast':
      return (at ?? 0) > 60 ? `요청이 많아요. ${Math.ceil(at! / 60)}분 뒤에 다시 해 주세요` : '잠시 후 다시 시도해 주세요.';
    case 'wait':
      return '답이 오면 더 보낼 수 있어요';
    case 'ended':
      return '끝난 대화예요';
    case 'nodm':
      return '지금은 말을 걸 수 없는 상대예요';
    case 'nick':
      return '우리 테이블에 같은 닉네임이 있어요';
    case 'word':
      return '이 닉네임은 쓸 수 없어요';
    case 'full':
      return '자리가 꽉 찼어요';
    case 'locked':
      return '지금은 쉬는 테이블이에요';
    case 'closed':
      return '오늘 영업을 마쳤어요';
    case 'entry':
      return '입장 코드가 달라요';
    case 'banned':
      return '지금은 들어올 수 없어요';
    case 'nocode':
      return '예전 QR이에요. 직원에게 말씀해 주세요';
    case 'changed':
      return '그사이 다른 손님으로 바뀌었어요';
    case 'done':
      return '다른 직원이 먼저 처리했어요';
    case 'missing':
      return '방금 자리를 떠났어요';
    case 'bad':
      return '다시 확인해 주세요';
    case 'auth':
      return '비밀번호를 확인해 주세요';
    default:
      return '요청을 처리하지 못했어요. 다시 시도해 주세요.';
  }
}

const SNACKS = [
  '삼각김밥',
  '바나나우유',
  '컵라면',
  '핫바',
  '훈제란',
  '초코우유',
  '딸기우유',
  '소시지빵',
  '크림빵',
  '캔커피',
  '참치마요',
  '육포',
  '얼음컵',
  '치즈스틱',
  '단팥빵',
  '어묵꼬치',
  '군고구마',
  '호빵',
  '쭈쭈바',
  '붕어빵',
  '꼬마김밥',
  '소라빵',
  '슬러시',
  '콜라한캔',
  '1+1',
  '2+1',
  '전주비빔',
  '반숙란',
  '핫도그',
  '옥수수빵',
];
/** 기본 닉네임 후보 */
export const snack = () => SNACKS[Math.floor(Math.random() * SNACKS.length)]!;

export const ICE = ['반가워요!', '게임 같이 하실래요?', '추천 메뉴 있으세요?', '같이 건배할까요?'];
