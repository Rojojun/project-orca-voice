# 6단계 보충: 보호된 워커의 Gradle, 게시 토큰, 패키지 캐시

2026-12-23. 환경은 macOS 27.2, claude 2.1.355, Gradle 9.9.2(Spring 확인은 8.14.3), JDK 17이다.

**결과: Gradle 빌드와 시험이 된다. Orca와 다른 세션으로 가는 길은 그대로 막혀 있다.**
claude의 `allowLocalBinding`은 계속 꺼 둔다. Gradle이 든 명령만 우리 샌드박스로 돌리고, 그 워커에게 정해 준 포트 256개 안에서만 로컬 통신을 허용한다.

## 1. 확인한 사실

**Gradle이 여는 것.** 모두 0번 포트를 요청해 커널이 번호를 고른다.

| 무엇 | 포트와 방향 |
|---|---|
| 데몬 | `127.0.0.1`의 임시 TCP 포트를 열고 gradlew가 접속한다 |
| 파일 잠금 | gradlew와 데몬이 UDP 포트를 하나씩 연다 |
| 시험 워커 | 데몬 쪽 TCP 포트로 접속한다 |

`--no-daemon`도 한 번 쓰는 데몬을 띄우므로 여는 것은 줄지 않는다.

**claude의 샌드박스.** 생성된 규칙을 직접 보았다.
- 기본값은 자기 프록시 말고는 로컬 포트의 열기, 받기, 접속을 모두 막는다.
- `allowLocalBinding: true`는 모든 로컬 포트로 접속하는 것까지 연다.
- `deniedDomains`에 로컬 포트를 적어도 규칙은 바뀌지 않는다. `allowLocalPorts`는 접속만 열고 포트 열기는 열지 않는다.

**Orca로 가는 길.** 실제 Orca에는 읽기 요청만 했고 토큰 값은 적지 않았다.
- 유닉스 소켓 하나, 웹소켓 포트 6768, 켤 때마다 바뀔 수 있는 훅 포트가 있다.
- 토큰이 없거나 틀리면 유닉스 소켓은 `unauthorized`, 웹소켓은 4001로 거절한다. 웹소켓 포트의 `GET /`는 토큰 없이 웹 페이지를 준다.
- 런타임 토큰은 `orca-runtime.json`(0600)에만 있다. 환경 변수와 프로세스 목록에는 없다.
- 훅 토큰은 `agent-hooks/endpoint.env`와, Orca가 띄운 claude와 node의 환경 변수에 있다.

## 2. 방법 비교

| 방법 | 판단 |
|---|---|
| (가) 로컬 통신을 켜고 Orca의 포트와 소켓만 막기 | claude 설정으로는 할 수 없다. 훅 포트가 바뀌면 뚫린다 |
| (나) 로컬 통신을 켜고 토큰만 감추기 | 다른 Claude와 Codex 세션, whisper-server, DataGrip, 사용자의 서버와 DB, Docker가 열린다 |
| (다) 둘을 함께 | (나)의 위험이 남는다 |
| **(라) 정해 준 포트만 허용** | 골랐다. 막을 것을 적지 않으므로 Orca가 다시 켜져 포트가 바뀌어도 닿지 않는다 |

**고른 방법의 구조**
1. 훅(`guard-hook.ts`)이 명령 자리의 `gradle`, `gradlew`를 알아보고 `ov-gradle '<원래 명령>'`으로 바꾼다. 설정으로 켜는 것이 아니라 그런 명령일 때만 적용된다.
2. 실행기(`gradle-run.ts`)가 36000~44000에서 빈 묶음(256개)을 골라 sandbox-exec로 명령을 돌린다. 적지 않은 것은 모두 막힌다.
3. JVM 에이전트(`port-agent.c`)가 0번 포트 요청을 묶음 안의 번호로 바꾼다. 빌드가 되게 돕기만 하고, 막는 일은 커널 규칙이 한다.
4. 인터넷은 실행기의 프록시로만, Gradle과 Maven Central의 443번으로만 나간다. 배포판은 GitHub으로 넘어가므로 실행기가 받아 sha256을 확인한다.

## 3. 결과

시험은 `test/gradle-real.test.ts`, `test/gradle.test.ts`, `testkit/gradle-worker-real.ts`에 있다.
**claude와 훅과 샌드박스는 진짜이고, 모델은 정해진 명령을 내는 가짜다.** 진짜 모델로는 돌리지 않았다.

| 확인 | 결과 |
|---|---|
| Java: `./gradlew build`, `test`, 임시 웹 서버 시험, Mockito 시험 | 됨 |
| Kotlin(플러그인 2.2.21): 같은 것 | 됨 |
| 두 번째 빌드의 데몬 재사용, 끝난 뒤 데몬 정리 | 됨 |
| 실제 Orca 터미널의 대화형 워커에서 Java 빌드, 커밋, 완료 보고 | 됨. 멈추면 데몬도 끝난다 |
| Spring Boot 3.5.6, `RANDOM_PORT` 시험 | 됨 |
| Spring Boot 3.5.6, `DEFINED_PORT`(18099) 시험 | **안 됨**. 정해진 번호는 닫혀 있다 |

**빌드 스크립트 안에서 해 보아 막힌 것**(70가지가 넘고, 되어야 하는 대조군은 모두 됐다)
- `orca` 명령, Orca의 소켓과 포트와 토큰 파일, 다른 세션에 보내기
- 다른 로컬 서버(IPv4, IPv6, `::ffff:127.0.0.1`), Docker와 ssh-agent의 소켓, 링크로 돌아가기
- 다른 프로세스의 환경 변수 읽기, 다른 JVM에 붙기, 신호 보내기, launchd 조회
- 폴더 밖과 `.git/hooks`에 쓰기, 다른 워커의 Gradle 홈과 임시 폴더와 npm 캐시에 쓰기
- 허용하지 않은 인터넷 주소. `./gradlew … && git push`는 훅이 거부한다

**기존 시험**: `stt-real`을 뺀 전체가 통과했고 타입 오류가 없다. 동작이 바뀌어 고친 기대값은 다음과 같다.
- `guard.test.ts`, `guard-real.test.ts`: "Gradle은 거부"를 뺐다. 새 동작은 `gradle.test.ts`가 본다.
- `policy.test.ts`: 외부 명령을 실행하는 파일의 목록에 `gradle-run.ts`를 더했다. 대신 데몬이 이 파일에서 가져다 쓰는 이름을 셋으로 묶는 확인을 넣었다.

## 4. 만들다 찾은 결함(모두 고침)

- `(deny default)`가 `process-info*`를 막지 않아 다른 프로세스의 환경 변수(훅 토큰이 있다)와 launchd 목록이 읽혔다. 따로 막았다.
- JVM용 임시 폴더의 이름을 워커 번호만으로 지어, 데이터 폴더가 다른 데몬의 같은 번호 워커와 겹쳤다. 데이터 폴더까지 넣은 해시로 바꿨다.
- `lsof`는 찾는 것 중 하나만 없어도 1로 끝난다. 이것을 "아무도 없음"으로 읽어, 남이 쓰는 포트 묶음을 비었다고 보았다.

## 5. 추가로 맡은 것

**게시 토큰(F1)**
- 읽기를 막은 곳: `~/.npmrc`, `~/.docker/config.json`, `~/.config/gh`, `~/.codex/auth.json`, `~/.gradle`의 `gradle.properties`와 `init.d`와 `init.gradle`, `~/.m2`의 `settings.xml`과 `settings-security.xml`.
- `npm_config_userconfig=/dev/null`을 주고, 게시용 환경 변수를 지운다.
- 작업 폴더의 `.npmrc`나 `gradle.properties`에 토큰이 그대로 있으면 이유를 알리고 띄우지 않는다. `${NPM_TOKEN}`처럼 이름만 적은 것은 띄운다.
- 확인: `npm run` 속의 `npm config list`에 토큰이 없고, `npm whoami`는 로그인이 필요하다며 실패하고, `npm install`은 된다. Gradle에서도 사용자의 속성이 보이지 않는다.
- `./gradlew publish`는 `--dry-run` 말고 진짜 명령으로도 돌려 프록시가 막는 것을 보았다. **처음 몇 번은 저장소 주소가 실제 Sonatype 스냅숏 주소였다.** 자격 증명은 가짜였고 접속 전에 막혀 나간 것은 없다. 지금은 없는 주소(`repo.invalid`)를 쓴다.

**패키지 캐시**
- npm 캐시와 `GRADLE_USER_HOME`을 워커마다 따로 두고, 7일이 지나면 사본과 함께 지운다.
- 확인: 한 워커가 자기 npx 코드를 바꾸면 자기에게만 영향이 있다. 다른 워커의 npm 캐시와 Gradle 홈에는 쓸 수 없고, 그쪽의 npx는 원래 코드로 돈다.

## 6. 안 되는 것과 남는 위험

**안 되는 것**
- 정해진 번호의 포트를 여는 시험, 떠 있는 DB와 Docker를 쓰는 시험(Testcontainers).
- Google Maven, 사내 Nexus, GitHub 등 다른 저장소. 사용자의 `~/.gradle` 설정과 자격 증명.
- `make`나 `bash -c` 안에서 부르는 gradlew. 훅이 알아보지 못해 claude의 샌드박스에서 실패한다.
- Gradle이 아닌 도구가 로컬 포트를 여는 시험.

**남는 위험**
- Gradle 데몬이 쉬는 동안(최대 10분) 다른 프로그램이 그 워커의 묶음 안 포트를 열면 닿을 수 있다. 다음 Gradle 명령 때 새 묶음을 고른다.
- 허용한 Gradle과 Maven 주소로 나가는 요청에 정보를 실어 보내는 것은 막지 못한다. 443번의 내용은 보지 않는다.
- 우리가 만든 샌드박스 규칙이라 macOS나 claude가 바뀌면 다시 확인해야 한다.

**비용**: 워커마다 의존성을 새로 받는다. 작은 Java 프로젝트의 Gradle 홈이 159MB였다. Kotlin은 데몬 안에서 컴파일하므로 큰 프로젝트는 메모리가 모자랄 수 있다. 에이전트를 만들려면 Xcode 명령줄 도구가 필요하다.

## 7. 확인하지 못한 것

- 진짜 모델이 모는 워커, Android 프로젝트, 크고 모듈이 많은 프로젝트.
- 이미 있는 launchd 서비스를 다시 띄우게 하는 시도, `launchctl submit`, `open`.
- Kotlin 프로젝트를 실제 Orca 터미널에서 빌드하는 것(Java로만 했다).

## 8. 남긴 것

시험이 만든 폴더가 `$TMPDIR/orca-voice-guard-*`, `$TMPDIR/orca-voice-live-gradle-*`, `/private/tmp/ov-501/*`에 남아 있다. 사용자의 임시 폴더에는 `ov-<해시>`와, macOS가 지우지 못하게 한 `ov-probe`가 있다. 내가 만든 터미널과 Gradle 데몬은 모두 닫았다.
