# 캘린더 투두 (Calendar Todo)

구글 캘린더의 14일 일정과 할 일을 한 화면에서 보는 **모바일 퍼스트 PWA**.
설치하면 홈 화면에서 앱처럼 열리고, 인터넷이 없어도 마지막 화면은 그대로 뜬다.

- 오늘 날짜 + 14일 날짜 스트립, 일정과 할 일을 같은 타임라인에
- 종일/시간별 일정 카드 (캘린더 색, 위치, 원본 일정 링크)
- 할 일 빠른 추가 · 날짜 지정(오늘/내일/이번 주/날짜 없음) · 중요(★) · 메모 · 완료 접기
- 할 일에 **시간(선택)** 지정 → `오전 9:30` 배지로 표시하고 이른 시간 순으로 정렬
- **정기 반복** — 매일 · 평일(월~금) · 매주(요일 여러 개) · 매월(시작일의 일자). 해당 날짜 탭마다 나오고, **날짜별로 따로 완료 체크**(`doneDates`)된다
- 각 할 일의 **📅 캘린더 추가** → 구글 캘린더 새 일정 화면(제목·날짜·시간·반복 규칙·메모 채워짐)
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

## 업데이트할 때

배포한 새 코드가 첫 실행에 바로 뜨게 하려면 세 곳의 버전을 함께 올린다.

1. `sw.js` 의 `VERSION`(예: `v1.1.4`) 과 `SHELL` 목록의 `?v=`
2. `index.html` 의 `css/styles.css?v=` · `js/app.js?v=`
3. `js/app.js` · `js/sync.js` 의 `import … ?v=`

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
sw.js                   서비스워커 (페이지·코드는 네트워크 우선, 아이콘은 캐시)
manifest.webmanifest    PWA 매니페스트
assets/                 아이콘 (tools/make_icons.py 로 생성)
tools/push_calendar.py  구글 캘린더 → 암호화 → Firebase
tools/add_todo.py       밖에서 할 일 하나 넣기 (시간·반복 지원)
```

## 할 일 데이터 구조

```json
{ "id": "t_...", "text": "에그만 재고 확인", "date": "2026-11-30",
  "time": "09:30",                                   // 없으면 null
  "repeat": { "freq": "weekly", "days": [1, 3] },    // 없으면 null · daily|weekdays|weekly|monthly
  "doneDates": { "2026-11-30": 1764460800000 },       // 반복 할 일의 날짜별 완료 시각
  "important": false, "memo": "", "done": false,
  "createdAt": 0, "updatedAt": 0, "doneAt": null, "deleted": false }
```

- `date` 는 반복 할 일의 **시작일**이다. 그 날부터 규칙에 맞는 날짜에만 나타난다.
- 반복 할 일의 완료는 `done` 이 아니라 `doneDates['YYYY-MM-DD']` 에 남기므로, 어제 체크해도 오늘은 다시 미완료로 뜬다.
- 예전 항목(`time`·`repeat`·`doneDates` 없음)은 그대로 읽이고 그대로 동작한다.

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

## tools/add_todo.py

밖에서(예: 밤 메모함 자동 반영) 할 일 하나를 암호화해 넣는다.

```bash
python3 tools/add_todo.py --text "에그만 재고 확인" --date 2026-11-30 --time 09:30
python3 tools/add_todo.py --text "아침 스트레칭" --repeat daily --time 07:00
python3 tools/add_todo.py --text "주간 정산" --date 2026-12-01 --repeat weekly --repeat-days 1,4 --time 18:30
```

| 옵션 | 설명 |
| --- | --- |
| `--text` | 할 일 내용 (필수) |
| `--date YYYY-MM-DD` | 시작일 · 반복 할 일은 이 날부터 |
| `--time HH:MM` | 시간 (없으면 생략) |
| `--repeat daily\|weekdays\|weekly\|monthly` | 반복 주기 (없으면 한 번짜리) |
| `--repeat-days 1,3,5` | `weekly` 일 때 요일 (0=일 … 6=토, 없으면 시작일 요일) |
| `--memo`, `--important` | 메모 · 중요 표시 |

## 개인정보

- 서버(Firebase RTDB)에는 암호문만 올라간다. 열쇠가 없으면 내용을 볼 수 없다.
- 앱은 캘린더를 수정하지 않고, 구글 계정 로그인 정보를 저장하지 않는다.
