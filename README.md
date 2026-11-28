# 캘린더 투두 (Calendar Todo)

구글 캘린더의 14일 일정과 할 일을 한 화면에서 보는 **모바일 퍼스트 PWA**.
설치하면 홈 화면에서 앱처럼 열리고, 인터넷이 없어도 마지막 화면은 그대로 뜬다.

- 오늘 날짜 + 14일 날짜 스트립, 일정과 할 일을 같은 타임라인에
- 종일/시간별 일정 카드 (캘린더 색, 위치, 원본 일정 링크)
- 할 일 빠른 추가 · 날짜 지정(오늘/내일/이번 주/날짜 없음) · 중요(★) · 메모 · 완료 접기
- 각 할 일의 **📅 캘린더 추가** → 구글 캘린더 새 일정 화면(제목·날짜·메모 채워짐)
- 기기 간 동기화 + **종단간 암호화** (열쇠는 링크의 `#k=` 에만)

## 주소 형식

```
https://<배포주소>/?sync=<syncId>#k=<열쇠>
```

- `sync`·`k` 가 없으면 **이 기기에만 저장**하는 단독 앱으로 바로 동작한다.
- `sync`·`k` 가 있으면 Firebase 에서 암호문을 받아 복호화하고, 할 일을 암호화해 올린다.
- 열쇠는 256비트 AES-GCM 키의 base64url(43자)이고 **서버로 전송되지 않는다**(URL fragment).
- 한 번 연 링크는 기기에 저장되어, 다음부터는 주소 없이 열어도 같은 방을 쓴다.
- 다른 기기는 `⋯ → 다른 기기 링크 붙여넣기` 로 연결한다.

## 일정 데이터 흐름

```
gog calendar (14일) → tools/push_calendar.py → AES-256-GCM → Firebase RTDB /todo/<syncId>/calendar.json
                                                                        ↓
                                                     앱이 #k= 열쇠로 복호화해 표시
```

- 캘린더는 **읽기 전용**이다. 앱은 일정을 만들지 않고, 필요하면 구글 캘린더 새 일정 링크로 넘긴다.
- 할 일은 앱이 `/todo/<syncId>/todos.json` 에 암호문으로 올린다. 서버에는 `{v:2, iv, ct}` 만 남는다.

## 배포 (GitHub Pages)

1. 저장소 `Settings → Pages → Source: Deploy from a branch → main / (root) → Save`
2. 1~2분 뒤 `https://kylee2329-cpu.github.io/Calendar-todo/` 에서 열린다.
   **경로의 대소문자를 지켜야 한다**(`calendar-todo` 로 쓰면 404).
3. 휴대폰에서 그 주소를 열고 `?sync=…#k=…` 가 붙은 링크로 한 번 열면
   그 뒤로는 주소 없이 열어도 같은 방을 쓴다. 홈 화면에 추가하면 앱처럼 뜬다.

## 개발 · 검증

```bash
python3 -m http.server 8765          # 이 폴더에서
open http://127.0.0.1:8765/
```

- 검증 스크립트는 저장소에 포함하지 않았다(개인 캘린더 데이터가 들어간 스크린샷과 함께 로컬 보관).
- `screenshots/` 는 `.gitignore` 에 있다.

## 구조

```
index.html              화면
css/styles.css          스타일 (라이트/다크)
js/app.js               렌더링 · 할 일 · 동기화 루프
js/crypto.js            AES-256-GCM 봉인/해제
js/store.js             localStorage 저장소
js/sync.js              Firebase RTDB REST
sw.js                   서비스워커 (앱 셸 캐시, Firebase 는 직통)
manifest.webmanifest    PWA 매니페스트
assets/                 아이콘 (tools/make_icons.py 로 생성)
tools/push_calendar.py  구글 캘린더 → 암호화 → Firebase
```

## tools/push_calendar.py

```bash
# 새 방 만들기 (syncId·열쇠·링크 출력)
python3 tools/push_calendar.py --new --base-url https://example.github.io/calendar-todo/

# 설정 파일로 14일치 올리기 (매일 도는 명령)
python3 tools/push_calendar.py --config state/sync.json

# 저장해 둔 gog JSON 으로 평문 스냅샷만 만들기
python3 tools/push_calendar.py --in cal.json --out build/calendar.json --sync-id x --key y --dry-run
```

`state/sync.json` (커밋 금지):

```json
{ "syncId": "todo_...", "key": "<base64url 32바이트>", "account": "kylee2329@gmail.com",
  "baseUrl": "https://<배포주소>/" }
```

## 개인정보

- 서버(Firebase RTDB)에는 암호문만 올라간다. 열쇠가 없으면 내용을 볼 수 없다.
- 앱은 캘린더를 수정하지 않고, 구글 계정 로그인 정보를 저장하지 않는다.
