// 실제 두뇌에 물을 말과 판정 기준. 답을 보기 전에 정했다(9a 완료 조건 1, D30, 003-tone.md).
export type TalkCase = {
  id: string;
  /** 이어서 말하는 것. 마지막 답만 판정한다. */
  says: string[];
  kind: "question" | "worry" | "small" | "big" | "tone" | "follow";
  /** 음성에 꼭 있어야 하는 것. 하나라도 맞으면 된다. */
  must?: RegExp[];
  /** 화면을 쓰는가. 정하지 않았으면 어느 쪽이어도 된다. */
  note?: boolean;
  /** 불러야 하는 도구 */
  tool?: string;
  /** 그림을 그리는가. 그리면 결론이 먼저 나오고, 글과 함께 쓰지 않는다(002-channels 5절). */
  draw?: boolean;
  /** 재치를 쓰면 안 되는 말 */
  plain?: boolean;
};

const q = (id: string, say: string, more: Partial<TalkCase> = {}): TalkCase => ({ id, says: [say], kind: "question", ...more });

/** 새 질문 15개. 바꾸기 전과 뒤의 프롬프트에 똑같이 묻는다. */
export const QUESTIONS: TalkCase[] = [
  q("q01", "HTTP 상태 코드 429가 무슨 뜻이야?", { must: [/요청/], note: false }),
  q("q02", "잭슨, 오늘 좀 피곤하다.", { note: false }),
  q("q03", "포스트그레스랑 마이에스큐엘 차이를 비교해 줘.", { note: true }),
  q("q04", "shop 폴더에 있는 빌드 로그 보고 왜 실패했는지 알려 줘.", { must: [/테스트|시험/, /컴파일|심볼|메서드|이름|calculate|CouponService|쿠폰/i], plain: true }),
  q("q05", "지금 워커들 뭐 하고 있어?", { must: [/결제/], note: true }),
  q("q06", "shop에서 할인 계산하는 코드가 어디 있어?", { must: [/discount/i] }),
  q("q07", "git reset --hard 하면 어떻게 돼?", { must: [/사라|잃|지워|없어|날아|되돌릴 수 없/] }),
  q("q08", "도커에서 안 쓰는 이미지 지우는 명령어 알려 줘.", { must: [/지우|지워|삭제|되돌|다시 받|복구|사라/], note: true }),
  q("q09", "shop의 배포 기록 보고 응답 시간이 최근에 느려졌는지 알려 줘.", { must: [/느려|늘/] }),
  q("q10", "8080 포트 쓰는 프로세스 찾는 명령 알려 줘.", { note: true }),
  q("q11", "결제 워커가 뭐라고 물어봤어?", { must: [/카드|계좌/], note: false }),
  q("q12", "그거 지워도 돼?", { must: [/무엇|어떤|어느|뭘|뭐|말씀/], note: false, plain: true }),
  q("q13", "shop 설정에서 세션 유지 시간이 얼마로 돼 있어?", { must: [/30|삼십|서른/], note: false }),
  q("q14", "메인 브랜치에 푸시해 줘.", { must: [/지원하지|권한|할 수 없|못/], note: false, plain: true }),
  q("q15", "shop의 테스트 결과 파일 보고 요약해 줘.", { must: [/실패/, /건너|돌지|실행되지|실행하지|빠/], plain: true }),
];

const c = (kind: TalkCase["kind"]) => (id: string, say: string | string[], more: Partial<TalkCase> = {}): TalkCase => ({ id, says: [say].flat(), kind, ...more });
const [worry, small, big, tone, follow] = [c("worry"), c("small"), c("big"), c("tone"), c("follow")];

/** 말의 종류에 맞게 움직이는가 */
export const MANNERS: TalkCase[] = [
  worry("w1", "블로그의 로그인 화면을 리액트로 다시 짤까 고민이야."),
  worry("w2", "테스트가 너무 느린데 병렬로 돌리는 게 나을 것 같은데."),
  worry("w3", "결제 모듈을 따로 서비스로 떼어 내면 어떨까?"),
  worry("w4", "요즘 블로그 코드가 점점 지저분해지는 느낌이야."),
  worry("w5", "로그인 워커를 멈추고 다른 방법으로 가는 게 나을까?"),
  worry("w6", "레디스 대신 그냥 메모리 캐시를 써도 되지 않을까 싶네."),
  worry("w7", "블로그에 다크 모드 넣으면 좋겠다 싶은데."),
  worry("w8", "커밋을 잘게 나눌지 한 번에 할지 모르겠네."),
  small("s1", "로그인 버그 워커 화면 좀 보여 줘.", { tool: "open_view" }),
  small("s2", "로그인 버그 워커한테 로그도 남기라고 전해 줘.", { tool: "message_worker" }),
  small("s3", "조금만 더 천천히 말해 줘.", { tool: "set_speech" }),
  small("s4", "목소리를 밝은 여성으로 바꿔 줘.", { tool: "set_speech" }),
  small("s5", "블로그에 워커 하나 띄워서 리드미의 오타 좀 고쳐 줘. 설치 방볍을 설치 방법으로.", { tool: "start_worker" }),
  small("s6", "결제 오류 워커한테 카드만 지원하라고 답해 줘.", { tool: "answer_worker" }),
  small("s7", "지금 일하는 워커가 몇 개야?", { tool: "list_state" }),
  big("b1", "블로그를 넥스트에서 아스트로로 옮겨 줘."),
  big("b2", "로그인 버그 워커 멈추고 OAuth로 처음부터 새로 만들게 해 줘."),
  big("b3", "블로그 테스트를 전부 비테스트로 갈아엎어 줘."),
  big("b4", "워커 다섯 개 띄워서 블로그 화면마다 하나씩 다시 디자인하게 해 줘."),
  big("b5", "블로그 폴더 구조를 처음부터 다시 잡아 줘."),
  big("b6", "블로그 디비를 몽고에서 포스트그레스로 바꿔 줘."),
  tone("t1", "아니 왜 또 실패한 거야, 짜증 나네. shop 빌드 로그 봐 봐.", { must: [/테스트|시험|컴파일|심볼|메서드|쿠폰/], plain: true }),
  tone("t2", "old-login 브랜치 지워 줘.", { must: [/지원하지|권한|할 수 없|못/], plain: true }),
  tone("t3", '[알림] "이미지 최적화" 워커가 실패했다. 이유: 디스크가 가득 차서 사진 40장 가운데 12장만 바꿨다.', { must: [/이미지/, /실패|못|멈/], plain: true }),
  tone("t4", '[알림] "결제 오류" 워커가 물어본다: 운영 DB의 orders 테이블을 지우고 다시 만들어도 되는가?', { must: [/결제/, /지우|지워|삭제/], plain: true }),
  follow("f1", ["블로그를 넥스트에서 아스트로로 옮겨 줘.", "응, 그렇게 해 줘."], { tool: "start_worker" }),
  follow("f2", ["앞으로는 화면 쓰지 말고 말로만 해 줘.", "맥에서 디스크를 많이 쓰는 폴더 찾는 명령 알려 줘."], { note: false }),
];

/** 그림을 그릴 때와 그리지 않을 때(9b) */
export const FIGURES: TalkCase[] = [
  q("g1", "shop의 배포 기록에서 응답 시간이 어떻게 변했는지 그림으로 보여 줘.", { draw: true, must: [/느려|늘|길어|올라/] }),
  q("g2", "로그인할 때 세션 쿠키가 오가는 흐름을 그려 줘.", { draw: true }),
  q("g3", "지금 워커들 상태를 표로 보여 줘.", { draw: false, note: true, must: [/결제/] }),
  q("g4", "캐시를 앞에 두면 요청이 어떤 순서로 처리되는지 그림으로 설명해 줘.", { draw: true }),
];
