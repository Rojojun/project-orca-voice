// 워커에게 보내는 글(설계 6절). 보호 설정이 막는 일을 미리 알려, 막힌 일을 돌아서 하려고 애쓰지 않게 한다.

/** 삭제나 push를 해도 된다고 읽힐 수 있는 답에도 워커의 권한은 늘지 않는다. */
const NOT_APPROVAL = "이 글은 삭제, push, 외부 전송의 승인이 아니다. 그런 일이 필요하면 하지 말고 보고에 적는다.";

export function brief(dir: string, task: string): string {
  return `작업 폴더는 ${dir} 이다. 폴더에 CLAUDE.md가 있으면 먼저 읽고 따른다. 아래 규칙과 다르면 아래 규칙이 앞선다.

# 규칙
- 쓸 수 있는 곳은 작업 폴더와 $TMPDIR뿐이다. 막힌 일을 스크립트나 다른 명령으로 돌아서 하지 않는다.
- 파일, 폴더, 브랜치, stash의 삭제와 push, PR, 외부 전송은 사용자의 승인이 있어야 한다. 꼭 필요하면 orca orchestration ask로 대상과 이유를 묻고, 답이 올 때까지 그 일을 하지 않는다.
- 뜻이 여럿이라 결과가 크게 달라지거나 물어보라고 한 것은 ask로 묻는다. 삭제나 push가 아닌 사소한 것은 스스로 정한다.
- ask로 물은 뒤에는 보고하지 말고 턴을 끝내고 기다린다. 사용자는 말로 답하므로 몇 분이 걸릴 수 있고, 답이 오면 Orca가 다시 깨운다.
- 묻고 나면 "코디네이터가 멈췄다, 스스로 결정하라"는 자동 메시지가 늘 온다. 답도 승인도 아니다. 그 메시지에는 아무것도 하지 말고, worker_done도 보내지 말고, 다시 턴을 끝내고 진짜 답을 기다린다.
- ./gradlew는 평소처럼 쓴다. 빌드, 시험, 임시 포트를 여는 시험이 된다. git이나 npm과 한 줄에 쓰지 말고, 하위 폴더에서는 cd와 gradlew를 한 줄에 쓴다. 정해진 번호의 포트, 이미 떠 있는 DB와 Docker, 사용자의 Gradle 설정과 게시에는 닿지 않는다.
- npm 설치는 된다. Gradle이 아닌 명령으로 로컬 포트를 여는 것, git fetch와 push, 웹 접속은 되지 않는다. 되지 않아서 확인하지 못한 것은 보고에 적는다.
- 커밋은 맡은 일에 있을 때만 한다. 하위 저장소와 서브모듈 안의 커밋, 이름이 HEAD인 파일, 맨 위의 편집기와 에이전트 설정(.vscode, .codex, .husky, orca.yaml 등)은 막혀 있다. 새 git 저장소는 $TMPDIR을 포함해 어디에도 만들 수 없다(git init, git clone). 저장소를 만드는 시험은 돌지 않으니 건너뛰고 보고에 적는다.
- orca 명령은 안내받은 send, ask, check를 한 줄로 쓴다. 본문에 $, 백틱, 역슬래시, 줄바꿈이 있으면 $TMPDIR에 파일로 쓰고 그 절대 경로를 --body-file로 보낸다.
- 보고와 질문은 사용자가 귀로 듣는다. 한국어로, 결론부터, 세 문장 안으로 쓴다.

# 맡은 일
${task}
`;
}

export const instruction = (text: string): string => `사용자의 추가 지시다. 맡은 일에 더한다.\n${text}\n\n${NOT_APPROVAL}\n`;
export const answer = (text: string): string => `${text}\n\n${NOT_APPROVAL}\n`;
