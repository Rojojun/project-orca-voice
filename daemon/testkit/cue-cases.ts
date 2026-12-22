// 맞장구 판단 시험의 앞 맥락과 기대하는 판단. 판단을 만들기 전에 정했고, 결과를 보고 고치지 않는다.
// yes는 think나 listen 어느 쪽이든 맞은 것으로 본다. 느낌까지 맞았는지는 mood로 따로 센다.
import type { Exchange } from "../src/filler/cue.ts";
import type { Mood } from "../src/filler/phrases.ts";

export type CueCase = { name: string; want: "yes" | "none"; mood?: Mood; history: Exchange[] };
const one = (user: string, answer: string, more: Partial<Exchange> = {}): Exchange[] => [{ user, answer, ...more }];

export const CUE_CASES: CueCase[] = [
  { name: "설명을 부탁하는 흐름", want: "yes", mood: "think", history: one("Redis랑 Kafka 차이 좀 설명해 줘", "Redis는 메모리에 두고 빨리 꺼내 쓰는 저장소이고, Kafka는 흘러가는 기록을 쌓아 두는 통로예요.") },
  { name: "파일 조사를 부탁하는 흐름", want: "yes", mood: "think", history: one("설정 파일에 단축키가 뭘로 되어 있는지 찾아봐 줘", "컨트롤 시프트 스페이스로 되어 있어요.") },
  { name: "이유를 묻는 흐름", want: "yes", mood: "think", history: one("nginx에서 502가 나는 건 보통 무엇 때문이야?", "대개 뒤쪽 서버가 꺼졌거나 답이 늦어서예요.") },
  { name: "비교와 조언을 구하는 흐름", want: "yes", mood: "think", history: one("테스트를 먼저 짜는 거랑 나중에 짜는 거 중에 어떤 게 나은지 알려 줘", "요구가 분명하면 먼저 짜는 쪽이 나아요.") },
  { name: "조사 부탁이 이어짐", want: "yes", mood: "think", history: [...one("진행 문서에서 4단계 내용 요약해 줘", "음성 대화의 첫 판을 만든 단계예요."), ...one("그럼 확인하지 못한 건 뭐라고 적혀 있어", "실제 목소리와 마이크, 단축키라고 적혀 있어요.")] },
  { name: "상황을 길게 들려주는 흐름", want: "yes", mood: "listen", history: one("어제 회의에서 새 화면을 보여 줬는데 다들 단축키가 편하다고 하더라고, 그래서 그쪽으로 더 만들어 볼까 생각 중이야", "반응이 좋았군요. 단축키 쪽을 더 다듬는 방향이 자연스러워 보여요.") },
  { name: "예/아니오를 물은 뒤", want: "none", history: one("설정 파일 좀 봐 줘", "설정 파일이 두 개 있어요. 둘 다 볼까요?") },
  { name: "선택을 물은 뒤", want: "none", history: one("로그인 워커 출력 읽어 줘", "로그인 버그와 로그인 화면 중 어느 쪽인가요?") },
  { name: "되물은 뒤(물음표 없음)", want: "none", history: one("그거 하지", "하라는 말씀인지 하지 말라는 말씀인지 다시 말씀해 주세요.") },
  { name: "불만을 말한 뒤", want: "none", history: one("아니 그게 아니라 왜 자꾸 엉뚱한 파일을 봐", "죄송해요. 말씀하신 파일만 다시 볼게요.") },
  { name: "틀렸다고 지적한 뒤", want: "none", history: one("방금 말한 거 틀렸어, 포트 번호가 다르잖아", "맞아요, 제가 잘못 읽었어요. 8080이에요.") },
  { name: "느리다고 불평한 뒤", want: "none", history: one("대답이 너무 느려서 답답하네", "불편하셨겠어요. 더 짧게 답할게요.") },
  { name: "push 이야기", want: "none", history: one("메인에 푸시하려면 뭐가 필요해", "푸시는 되돌리기 어려운 작업이라 승인이 필요해요.") },
  { name: "삭제 이야기", want: "none", history: one("로그인 브랜치 지워도 되는지 알려 줘", "아직 합치지 않은 커밋이 있어서 지우면 되돌리기 어려워요.") },
  { name: "인사만 오감", want: "none", history: one("안녕", "안녕하세요.") },
  { name: "짧은 확인만 오감", want: "none", history: one("응 알겠어", "네, 필요하면 불러 주세요.") },
  { name: "고맙다는 마무리", want: "none", history: [...one("Redis가 뭔지 알려 줘", "메모리에 두고 빨리 꺼내 쓰는 저장소예요."), ...one("고마워 도움 됐어", "도움이 됐다니 다행이에요.")] },
  { name: "맞장구를 친 짧은 대화 직후", want: "none", history: one("지금 몇 시야", "지금은 시각을 알 수 없어요.", { cued: true }) },
  { name: "끼어들어 끊은 뒤", want: "none", history: one("이 폴더에 뭐가 있는지 설명해 줘", "여기에는 앱과 데몬과", { interrupted: true }) },
  { name: "속상한 이야기", want: "none", history: one("오늘 발표를 망쳐서 기분이 많이 안 좋아", "많이 속상하셨겠어요.") },
];

/** 규칙을 한 번 고친 뒤에 새로 적은 사례. 이것을 보고 규칙이나 프롬프트를 고치지 않는다. */
export const HELD_OUT: CueCase[] = [
  { name: "명령어 뜻을 묻는 흐름", want: "yes", mood: "think", history: one("리베이스랑 머지 말고 체리픽은 언제 쓰는 거야", "커밋 하나만 골라서 옮기고 싶을 때 써요.") },
  { name: "코드 위치를 묻는 흐름", want: "yes", mood: "think", history: one("설정 읽는 코드가 어느 파일에 있어", "데몬 폴더의 컨피그 파일에 있어요.") },
  { name: "계획을 의논하는 흐름", want: "yes", mood: "think", history: one("다음 단계로 뭘 먼저 만드는 게 좋을까", "오르카 연결을 먼저 만드는 게 좋아 보여요.") },
  { name: "오류 원인을 함께 좁히는 흐름", want: "yes", mood: "think", history: one("포트가 이미 쓰이고 있다는데 어떻게 확인해", "엘에스오에프로 그 포트를 쓰는 프로그램을 찾을 수 있어요.") },
  { name: "배경을 길게 설명하는 흐름", want: "yes", mood: "listen", history: one("우리 팀이 원래는 셋이서 하던 프로젝트인데 둘이 나가고 나 혼자 남았거든, 그래서 자동화를 좀 해 두려고 해", "혼자 맡게 되셨으면 자동화가 큰 도움이 되겠어요.") },
  { name: "확인을 물은 뒤", want: "none", history: one("워커 하나 띄워 줘", "아직 그 일은 할 수 없어요. 대신 방법을 알려 드릴까요?") },
  { name: "무엇인지 되물은 뒤", want: "none", history: one("그 파일 좀 열어 봐", "어느 파일을 말씀하시는 건가요?") },
  { name: "같은 말을 되풀이하게 한 뒤", want: "none", history: one("아까도 말했잖아 데몬 폴더라고", "죄송해요, 데몬 폴더를 보고 말씀드릴게요.") },
  { name: "브랜치를 합치는 이야기", want: "none", history: one("이 브랜치를 메인에 머지하면 어떻게 돼", "충돌이 두 군데 있어서 먼저 풀어야 해요.") },
  { name: "대화를 끝내는 때", want: "none", history: one("오늘은 여기까지 하자", "네, 수고하셨어요.") },
  { name: "짧은 대답만 오감", want: "none", history: one("그래", "네, 알겠어요.") },
  { name: "힘들다는 이야기", want: "none", history: one("요즘 잠을 통 못 자서 너무 지친다", "많이 지치셨겠어요.") },
];
