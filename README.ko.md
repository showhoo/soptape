<p align="center"><img src="extension/icons/icon-128.png" width="96" alt="SOPTape"></p>

<h1 align="center">SOPTape (映步)</h1>

<p align="center"><a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.ja.md">日本語</a> · <b><a href="README.ko.md">한국어</a></b> · <a href="README.de.md">Deutsch</a> · <a href="README.fr.md">Français</a> · <a href="README.es.md">Español</a></p>

> **클라우드 업로드 없이 100% 로컬에서 모든 웹 워크플로를 민감 정보가 마스킹된 단계별 SOP 가이드로 변환합니다.**

**SOPTape (映步)**(`soptape@isot.si`)는 **Firefox 140.0+**(데스크톱 및 Android `142.0+`)와 **Chrome / Edge 120+**를 지원하는 완전 로컬·무클라우드·무텔레메트리 Manifest V3 브라우저 확장 프로그램입니다. 웹 인터랙션을 자동으로 캡처하고, 내보내기 전에 메모리에서 민감 정보를 영구적으로 픽셀 파괴한 뒤, 인터랙티브 HTML, 인쇄용 A4 PDF, 네이티브 Word `.docx`, Markdown `.zip`, 재편집 가능한 `.soptape.zip` 아카이브를 브라우저에서 직접 생성합니다.

<p align="center"><b><a href="https://microsoftedge.microsoft.com/addons/detail/idbkhdbekaipjgpbegnjehbodpgnmlki">Microsoft Edge에 설치</a></b> · <a href="https://isot.si/soptape/">홈페이지</a> · <a href="BUILD.md">AMO 빌드 가이드</a> · <a href="CHROMEWEBSTORE.md">Chrome 웹 스토어 사양</a> · <a href="LICENSE">라이선스</a></p>

---

## 핵심 기능 및 아키텍처

| 영역 | 아키텍처 및 구현 | 보장 사항 |
|---|---|---|
| **100% 에어갭 로컬 아키텍처** | Firefox `data_collection_permissions: { required: ["none"] }` 명시 선언 및 엄격한 오프라인 CSP(`script-src 'self'; object-src 'self'; connect-src 'self' data: blob:`) 적용 | 회원가입, 계정, 클라우드 서버, 워터마크, 가이드 수 제한 없음. ERP, 금융 백오피스, 의료 포털, 폐쇄형 사내망에서도 안전하게 사용 |
| **온디맨드 동적 주입(유휴 오버헤드 0바이트)** | 정적 `<all_urls>` 콘텐츠 스크립트 제거. 기록 시에만 `scripting.executeScript`(`injectImmediately: true`)로 `loading`, `complete`, `tabs.onCreated`, `tabs.onActivated` 시점에 동적 주입 | 선택형 닫힌 Shadow DOM HUD 필 제공, 완료 즉시 `SOPTAPE_DISPOSE`로 깔끔하게 정리, `520ms` 캡처 페이서 및 `350ms` 버스트 중복 제거 |
| **캡처 시점 프라이버시 실드 및 역연산 방지 마스킹** | `input[type="password"]`, `autocomplete="cc-*"`, `[data-sensitive]`, 비밀키/토큰 입력란 자동 감지. 수동 캡처용 뷰포트 실드(`Alt+Shift+S`용 `SOPTAPE_COLLECT_VIEWPORT_SHIELD`)와 `Range.getClientRects()` 기반 가시 PII 스캔(이메일, Luhn 검증 카드 번호, `Bearer` / `Basic` / `x-api-key`, `sk-` / `ghp_` / `glpat-` / `AKIA` 토큰) | 내보내기 전 비가역 픽셀 파괴 적용: `pixelate`(RGB 블록 평균화), `blur`(12× 다운샘플 + 3패스 박스 블러 + ±3 결정론적 휘도 디더링, `ctx.filter` 무의존), `solid`(`#0F172A` 블랙아웃) |
| **제로 키로깅 7단계 시맨틱 제목 및 CJK IME 지원** | **EN** / **`zh-CN`** 기반 7단계 접근성 폭포수(`aria-label` → `aria-labelledby` → `<label>` → 버튼 텍스트 → `placeholder`/`alt` → 가독화된 `name` → 역할 기본값). 오픈 Shadow DOM 타깃을 `ev.composedPath()[0]`으로 해석 | 캡처 단계 `compositionstart` / `compositionend` / `input`으로 CJK IME, 붙여넣기, 자동 완성을 지원하며 `element.value` 및 `InputEvent.data`는 절대 읽지 않음. URL 쿼리/해시의 `token`, `access_token`, `api_key`, `key`, `code`, `secret`, `jwt`, `session`, `password` 자동 정제 |
| **Studio 2패널 비파괴 워크벤치** | 원자적 IndexedDB `soptape_db` v1(`projects` / `steps` / `step_blobs`), 단일 트랜잭션 캐스케이드 삭제 안전성, 부동소수점 간격 O(1) 재정렬 + 실시간 배지 동기화, `DebouncedProjectSaver`로 프로젝트 간 덮어쓰기 방지 | 드래그 및 버튼 순서 변경, 4개 모서리 리사이즈 핸들(`nw`/`ne`/`sw`/`se`, 교차 반전 지원), 화살표 `tail`/`tip` 끝점 개별 드래그, 더블 클릭 콜아웃 편집 및 비콘 배치, 고대비 4색 팔레트(`#EF4444`, `#0284C7`, `#10B981`, `#F59E0B`), `1×` / `1.5×` / `2×` 경계 클램프 스마트 자동 확대 크롭, 30단계 실행 취소/다시 실행(`StepHistoryManager`), `Ctrl+V` OS 스크린샷 붙여넣기, `Alt+ArrowUp` / `Alt+ArrowDown` 단계 이동, 전역/개별 마스킹 썸네일 재렌더링, 팝업·사이드바·Studio 전반의 3상태 테마 전환(`Auto` / `Light` / `Dark`) |

---

## 5종 무의존 오프라인 내보내기 + 원클릭 클립보드 공유

모든 내보내기는 순수 TypeScript로 로컬 브라우저에서 실행되며 런타임 npm 의존성과 외부 네트워크 호출이 전혀 없습니다.

| # | 형식 | 출력 및 기술적 특징 |
|---|---|---|
| 1 | **인터랙티브 단일 HTML + A4 인쇄 PDF** | PNG가 base64로 내장된 단일 파일 `<slug>.html`. 검색어 자동 초기화 고정 목차, 선명한 A4 인쇄를 위한 `beforeprint` / `afterprint` 훅, 단계별 복사 버튼, 네이티브 `<dialog>` 확대 라이트박스, 라이트/다크 전환 제공(`zh-CN` 출력 시 `SOPTape 映步` 현지화 표기) |
| 2 | **네이티브 Word(`.docx`)** | 순수 TS ECMA-376 OOXML 생성기. A4 인쇄 폭 `5,733,288 EMUs` 정밀 스케일링 및 `0.75pt` `#CBD5E1` 프레임 테두리 적용. 유효한 이모지는 유지하면서 XML 1.0 단독 서로게이트를 엄격히 제거 |
| 3 | **Markdown + PNG 애셋(`.zip`)** | YAML 프런트매터와 URL 백틱 이스케이프가 적용된 Wiki/Git용 번들. GitHub, Notion, Linear, Feishu, Slack에 바로 붙여넣는 원클릭 **Markdown 복사** 및 **단계 PNG 복사** 포함 |
| 4 | **안전 공유 프로젝트 아카이브(`.soptape.zip`)** | 기본값으로 비가역 마스킹이 영구 반영된 이미지를 포함해 원본 민감 픽셀 유출을 차단하면서도, 비콘·화살표·크롭·텍스트는 계속 편집 가능 |
| 5 | **무손실 개인 백업(`.soptape.zip` Raw 모드)** | 재편집용 원본 이미지를 보관하며 강화된 오프라인 가져오기 엔진 탑재: 최대 `300`개 항목, `150 MB` 스트리밍 압축 해제 상한, Zip-Slip 거부, 암호화 플래그(bit 0) 거부, `images/*.png` 화이트리스트, 8바이트 PNG 매직 헤더 검사, `[0, 1]` 좌표 클램핑 |

---

## 키보드 단축키

| 동작 | 기본 단축키 |
|---|---|
| SOP 기록 시작 / 종료 | `Alt+Shift+R` |
| 수동 스크린샷 단계 캡처(뷰포트 프라이버시 실드 포함) | `Alt+Shift+S` |
| Studio: OS 스크린샷을 새 단계로 붙여넣기 | `Ctrl+V` |
| Studio: 이전 / 다음 단계 이동 | `Alt+ArrowUp` / `Alt+ArrowDown` |
| Studio 캔버스: 선택 / 마스킹 / 강조 / 화살표 | `V` / `R` / `H` / `A` |
| Studio 캔버스: 실행 취소 / 다시 실행 / 선택 레이어 삭제 | `Ctrl+Z` / `Ctrl+Y`(`Ctrl+Shift+Z`) / `Delete` |

---

## 소스에서 빌드, 테스트 및 패키징

**Node.js >= 22.0.0**이 필요합니다(네이티브 바이너리, Python, 런타임 npm 의존성 불필요).

```bash
npm install
npm run check
```

TypeScript 엄격 타입 검사, 비압축 esbuild 번들링, 전체 자동화 테스트 스위트(실제 Headless Chrome CDP E2E 포함 **41/41** 통과), Mozilla AMO 정적 규정 검사(`web-ext lint --warnings-as-errors`: **0 errors / 0 warnings / 0 notices**)를 한 번에 실행합니다.

`dist-extension/` 생성 산출물:

- `dist-extension/soptape-firefox-0.1.0.xpi` — Mozilla Firefox `140.0+`(데스크톱 및 Android `142.0+`) MV3 패키지
- `dist-extension/soptape-firefox-0.1.0-source.zip` — AMO 검수용 자체 포함 소스 번들
- `dist-extension/soptape-chromium-0.1.0.zip` — Chrome / Edge `120+` MV3 패키지

---

## 브라우저에 압축 해제 로드

- **Firefox 140+**: `about:debugging#/runtime/this-firefox` → **임시 부가 기능 로드…** → `dist-firefox/manifest.json` 선택.
- **Chrome / Edge 120+**: `chrome://extensions` → **개발자 모드** 활성화 → **압축해제된 확장 프로그램을 로드합니다** → `dist-chromium/` 선택.

---

## 프라이버시, 보안 및 AMO 규정 준수

- **동적 코드 실행 및 위험 DOM 싱크 제로**: 빌드된 확장 프로그램 내 `eval()`, `new Function()`, `.innerHTML` 대입, 인라인 이벤트 핸들러, 원격 CDN 및 폰트 URL이 전혀 없습니다.
- **감사 가능한 비압축 JS**: `scripts/build-extension.mjs`가 `minify: false`, `keepNames: true`로 번들링하여 `dist-firefox/`의 출력 파일이 `src/`와 투명하게 대응됩니다.
- **커널 강제 오프라인 CSP**: `script-src 'self'; object-src 'self'; connect-src 'self' data: blob:`로 확장 페이지의 외부 네트워크 요청을 차단합니다.
- **데이터 수집 없음 명시**: Firefox 매니페스트에 `data_collection_permissions: { required: ["none"] }`을 선언하며 분석, 계정, 텔레메트리가 전혀 없습니다.

---

## 홈페이지 및 라이선스

- **홈페이지**: [https://isot.si/soptape/](https://isot.si/soptape/)
- **AMO 빌드 가이드**: [BUILD.md](BUILD.md)
- **Chrome 웹 스토어 사양**: [CHROMEWEBSTORE.md](CHROMEWEBSTORE.md)
- **라이선스**: [MIT License](LICENSE) © 2026 [showhoo](https://github.com/showhoo)

## 유지관리자

<p>
  <a href="https://isot.si/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://isot.si/assets/brand/badge-maintained-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="https://isot.si/assets/brand/badge-maintained-light.svg">
      <img alt="Powered by isot.si" src="https://isot.si/assets/brand/badge-maintained-dark.svg" height="28">
    </picture>
  </a>
</p>
