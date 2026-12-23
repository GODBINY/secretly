# 메시지 수신 중 창 깜빡임 조사

사용자가 작업 중 명확히 한 요구: 아래 Windows 작업표시줄의 주황색 깜빡임은 유지하고 Alt+Tab 앱 목록의 깜빡임은 없앤다.

## 원인과 확인 범위

- `messageNotification` → renderer `showNotification()` → main `show-notification`, `mentioned` → main `show-mention` 두 경로에서 `flashFrame(true)`를 매번 요청했다.
- Electron의 Windows 구현은 Chromium의 FlashFrame에 위임한다. Chromium 118 구현은 창 영역에 따라 `FLASHW_TRAY` 또는 `FLASHW_ALL`을 사용한다. 후자는 캡션과 작업표시줄을 함께 깜빡인다. 수신 시 이 광범위한 API를 반복 호출하는 점은 확인했다.
- typing/typingStop은 인디케이터 DOM만 갱신한다. 입력창 blur는 typingStop을 전송하고, window focus는 markAllRead를 전송한다. 수신 경로에는 BrowserWindow show/focus/restore/alwaysOnTop 전환이 없었다. did-finish-load의 기존 시작 포커스와 명시적 사용자 조작은 유지했다.
- 실제 사용자 앱이나 OS Alt+Tab을 조작하지 않았으므로, 원래 증상 전체의 OS 시각 재현이나 수정 후 Alt+Tab의 픽셀 결과는 확인하지 않았다. FLASHW_TRAY가 Alt+Tab UI에서 어떻게 표시되는지는 Windows 셸 환경에서 수동 확인이 남는다.

## 변경

- `client/main.js`: 수신의 `flashFrame(true)`를 작업표시줄 전용 helper로 교체했다. 첫 미확인 알림에만 요청해 반복 수신을 합치며, 사용자 포커스 복귀 시 기존 FLASHW_STOP과 제목 복원을 수행한다. 일반 알림은 ●, 멘션은 기존 🔵 제목 표시를 유지한다. 일반 알림이 멘션 표시를 덮지 않는다. 무음 멘션 Notification은 유지한다.
- `client/taskbar-attention.js`: Windows 기본 PowerShell/.NET을 숨긴 프로세스로 사용해 `FlashWindowEx`의 `FLASHW_TRAY=2`만 요청한다. 기존 Chromium과 같은 4회 횟수이며 캡션/전체 창 플래그, 창 활성화/표시/위치 변경 API는 쓰지 않는다. 핸들의 소유 PID와 현재 전경 여부를 네이티브 호출 직전에 확인한다. 포커스 복귀/창 닫기 때 대기 helper를 취소하며 10초 실행 제한을 둔다. 조직 정책 등으로 PowerShell/Add-Type이 차단되면 제목 표시는 남고 전체 창 깜빡임으로 되돌아가지 않는다.
- `test/client-notifications.test.js`: 실제 main/server 코드를 VM에서 실행해 IPC, 반복 수신, 명시적 창 조작, 수신 중 강제 창 동작 부재, 작업표시줄 helper 인수, 취소/실패, 서버 ON/OFF·멘션·typing 라우팅을 검증한다.
- `test/client-notifications.electron.cjs`: 새 임시 프로필의 숨긴 비포커스 Electron 창에서 실제 renderer를 실행한다. HTTP(S)를 모두 차단하고 socket과 summary IPC를 mock한다. Windows native helper도 이 숨긴 HWND에서 실행한다.

## 검증 결과

- `node --test test/client-notifications.test.js`: 3개 통과.
- `node test/client-notifications.electron.cjs`: 백그라운드 20회 수신, typing/typingStop, 같은 방/다른 방 멘션, 방 자동 이동 부재, 읽지않음 표시, 알림 ON/OFF 전송 및 저장, 포커스 복귀 이벤트의 읽음 처리, 명시적 입력창 포커스 모두 통과. 실제 Windows helper의 격리 숨긴 HWND 실행도 종료 코드 0.
- 별도 네이티브 helper 컴파일 및 무효 HWND no-op 실행 종료 코드 0.
- `git diff --check`, helper JavaScript 구문 검사 통과.
- 서버/실제 Groq 호출, 사용자 비밀파일 열람, 실제 앱 종료/활성화, 배포, 커밋/푸시는 하지 않았다. 기존 미추적 `server/authorized-users.example.json`, `test/server-auth.integration.test.js`는 수정하지 않았다.

## 커밋 전 재검증 (2026-12-23)

- 알림 단위 테스트 3개, `test/summary-server-wiring.test.js` 회귀 테스트 1개, 격리 숨김 Electron renderer 및 Windows helper 테스트를 다시 실행해 모두 통과했다. main/helper 구문 검사도 통과했다.
- `electron-builder.yml`의 기존 `client/**/*` 규칙이 `client/taskbar-attention.js`를 포함한다. 설치된 electron-builder의 `FileMatcher`로 main/helper 포함과 `.env`, `server/.env.local`, 사용자 인증 JSON 및 임시 JSON, 이 조사 문서 제외를 확인했다. 설정 변경이나 설치 패키지 빌드/설치는 필요하지 않았고 수행하지 않았다.
- 비밀 파일의 내용은 열지 않았고, 실제 서버/API 호출이나 사용자 앱 재시작은 수행하지 않았다. Alt+Tab 육안 확인은 아래 수동 확인 절차로 남긴다.

## 적용과 남은 확인

현재 실행 중 앱에는 아직 반영되지 않는다. 사용자가 편한 시점에 앱을 종료한 다음 이 작업공간에서 `npm start`로 다시 실행하면 소스 변경이 적용된다. 설치된 패키지는 별도 빌드/설치가 필요하며 여기서는 수행하지 않았다.

수동 확인: 다른 창을 사용 중 상대가 알림 ON으로 메시지를 보냈을 때 아래 작업표시줄만 주황색으로 표시되는지, Alt+Tab 목록의 앱이 깜빡이지 않는지, 앱에 돌아오면 표시가 해제되는지 확인한다. 새로 온 반복 메시지는 앱으로 돌아오기 전까지 추가 깜빡임 요청을 만들지 않는다. 이 단계는 사용자 포커스를 보호하기 위해 자동 수행하지 않았다.

참고: [Microsoft FLASHWINFO 플래그](https://learn.microsoft.com/en-us/windows/win32/api/winuser/ns-winuser-flashwinfo), [Chromium 118 FlashFrame 구현](https://github.com/chromium/chromium/blob/118.0.5993.159/ui/views/win/hwnd_message_handler.cc#L936), [Electron NativeWindowViews](https://github.com/electron/electron/blob/v27.0.0/shell/browser/native_window_views.cc).
