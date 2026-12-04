# Scroll Gallery

핀터레스트 스타일의 이미지 공유 웹 서비스입니다. 이미지를 올리고, 보드에 모으고, 좋아요·댓글로 소통할 수 있습니다.
React 클라이언트와 Express API 서버를 혼자 설계·구현했고, 직접 구성한 클라우드 VM에 GitHub Actions로 자동 배포하고 있습니다.

- **배포 주소**: https://scrollgallery.duckdns.org
- **구성**: React(Vite) 클라이언트 + Node.js(Express) API 서버를 한 저장소에서 관리

> 시연용 서버(Oracle Cloud Always Free)에서 운영 중이라 점검이나 인스턴스 정책 때문에 잠시 접속되지 않을 수 있습니다.

<!-- TODO: 스크린샷/GIF 추가 (홈 피드 Masonry + 무한 스크롤, 핀 상세 + 댓글, 보드 상세)
![홈 피드](docs/home.gif)
-->

## 기술 스택

| 영역 | 사용 기술 |
|---|---|
| Client | React 19, Vite, React Router 7, Redux Toolkit(인증 상태), TanStack Query(서버 상태), CSS Modules, Floating UI |
| Server | Node.js, Express 5, MongoDB 네이티브 드라이버, JWT(access) + opaque refresh token, bcrypt, multer, sharp |
| Database | MongoDB Atlas (트랜잭션, Atlas Search) |
| 이미지 저장 | Cloudflare R2 (S3 호환 API, `@aws-sdk/client-s3`) |
| 인프라·배포 | Oracle Cloud VM(Ubuntu 24.04), Nginx, pm2, Let's Encrypt(certbot), DuckDNS, GitHub Actions |

## 주요 기능

- **인증**: 회원가입 / 로그인 / 로그아웃, access token 만료 시 자동 갱신
- **핀**: 이미지 업로드(리사이즈·WebP 변환), Masonry 피드 무한 스크롤, 상세, 수정, 삭제
- **좋아요**: 낙관적 업데이트(실패 시 자동 롤백)
- **보드**: 생성 / 수정 / 삭제, 보드에 핀 저장·제거, 보드별 핀 목록
- **댓글**: 댓글·대댓글(2단계), 대댓글에 답글 시 대상 사용자 멘션, 삭제 시 하위 답글 함께 삭제
- **검색**: 전체 핀 검색, 내가 만든 핀 검색 (Atlas Search)
- **프로필**: 사용자별 보드·핀 목록

## 아키텍처

```
브라우저 ──(HTTPS 443)──▶ Nginx ─┬─ /      → React 정적 파일(dist)
                                 └─ /api   → Node(Express, 127.0.0.1:4000)
                                               ├─▶ MongoDB Atlas
                                               └─▶ Cloudflare R2 (이미지)
```

React 정적 파일과 API를 Nginx가 같은 주소로 제공합니다. refresh token 쿠키를 `httpOnly` + `sameSite: 'strict'`로 설정했기 때문에, 같은 사이트 요청에만 쿠키가 전송되도록 한 주소로 묶었습니다.

```
scroll-gallery/
├─ .github/workflows/deploy.yml   # CI(lint·build·문법 검사) + main 푸시 시 자동 배포
├─ client/                        # React + Vite
│  └─ src/
│     ├─ api/          # fetch 함수
│     ├─ hooks/        # useAuthFetch, React Query 훅, 쿼리 키 팩토리
│     ├─ components/   # MasonryGrid, PinCard, Comment, Modal ...
│     ├─ pages/        # Home, PinDetail, BoardDetail, Profile, Search, PinUpload
│     └─ store/        # Redux 인증 상태
└─ server/                        # Express API
   ├─ routes/      # auth, pins, boards, comments, users, search
   ├─ middleware/  # auth(verifyToken), upload(multer 크기·형식 제한)
   └─ utils/       # token, pagination, validators, commentShape
```

## 기술적 결정

### 인증: opaque refresh token + rotation
- refresh token은 JWT가 아니라 `crypto.randomBytes`로 만든 랜덤 문자열을 DB(`refreshTokens`)에 저장합니다. 서버에서 언제든 바로 폐기할 수 있어야 했는데, 어차피 DB를 조회한다면 토큰이 스스로 정보를 담을 필요가 없다고 판단했습니다.
- 갱신할 때마다 기존 토큰을 지우고 새 토큰을 발급하며(rotation), 이미 사용된 토큰으로 요청하면 403으로 거부합니다.
- 클라이언트의 `useAuthFetch` 훅은 401을 받으면 refresh 후 원래 요청을 다시 보냅니다. 여러 요청이 동시에 401을 받으면 각자 refresh를 호출해 재사용 감지에 걸릴 수 있어서, 진행 중인 refresh Promise를 공유해 refresh가 한 번만 호출되도록 했습니다.
- refresh 실패는 401/403일 때만 세션 만료로 처리해 로그아웃시키고, 네트워크 오류나 5xx는 로그아웃시키지 않습니다.

### 두 저장소(R2 + MongoDB) 사이의 일관성
- 핀 생성은 R2 업로드(원본·최적화본) → DB 트랜잭션(Pin + BoardPin) 순서입니다. 두 시스템을 한 트랜잭션으로 묶을 수 없어서 실패 지점마다 보상 처리를 두었습니다.
  - R2 업로드 중 하나라도 실패하면 성공한 파일만 골라 삭제하고 에러로 응답합니다.
  - DB 트랜잭션이 실패하면 이미 올라간 R2 파일을 모두 삭제합니다.
- 핀 삭제는 DB 트랜잭션(핀 + 보드 연결 + 좋아요 + 댓글)을 먼저 끝내고, R2 파일 삭제는 `Promise.allSettled`로 따로 시도합니다. R2 삭제가 실패해도 사용자 응답에는 영향을 주지 않고 로그를 남깁니다.
- 좋아요의 중복 판단은 미리 조회하지 않고 `userId + pinId` unique 인덱스에 맡깁니다. 좋아요 문서와 `likeCount` 증가는 한 트랜잭션으로 묶었습니다.

### 이미지 처리
- 비용을 고려해 S3 대신 R2를 선택했습니다. S3 호환 API라 AWS SDK를 그대로 사용합니다.
- sharp로 너비 736px WebP 최적화본(`optimized/`)을 만들고, 상세 보기·원본 화질을 위해 원본(`originals/`)도 함께 보관합니다.
- 업로드는 multer에서 20MB 제한과 mimetype 허용 목록으로 1차 검사합니다. mimetype은 위조할 수 있어서 sharp로 실제 파일 포맷을 한 번 더 확인하고, 저장 확장자와 `ContentType`도 확인된 포맷을 기준으로 서버가 정합니다.

### 피드와 페이지네이션
- **커서 기반 페이지네이션**: 오프셋(`skip`) 방식은 스크롤 중 새 핀이 추가되면 중복·누락이 생기고, `skip`이 커질수록 느려집니다. 그래서 `_id` 커서 + `limit + 1`로 다음 페이지 여부를 판단합니다. 검색은 Atlas Search의 `searchAfter` + `searchSequenceToken`으로 같은 방식을 구현했습니다.
- **Masonry 레이아웃**: CSS `column-count`는 위에서 아래로 컬럼을 먼저 채워서 순서대로 배치되지 않고, `display: masonry`는 브라우저 지원이 불확실했습니다. 그래서 각 핀을 그 시점에 가장 짧은 컬럼에 넣는 그리디 알고리즘을 직접 구현했습니다. 업로드 때 저장한 width/height로 높이를 미리 계산하고, 무한 스크롤로 받은 핀은 기존 컬럼에 이어 붙입니다.

### 클라이언트 서버 상태 관리
- 처음엔 피드 상태를 직접 관리했지만, 업로드 패널과 상태를 공유하고 페이지를 오가면서 중복 로드 문제가 생겨 TanStack Query(`useInfiniteQuery`)로 바꿨습니다.
- 쿼리 키를 팩토리로 계층화해 필요한 범위만 무효화합니다. 예를 들어 댓글 작성 시 핀 상세는 `exact: true`로 해당 쿼리만, 댓글 목록은 접두사 매칭으로 대댓글까지 갱신합니다.
- 좋아요 여부 쿼리 키에 사용자 ID를 넣어, 로그아웃하거나 계정을 바꿨을 때 이전 사용자의 상태가 보이지 않게 했습니다.
- 4xx 에러는 다시 요청해도 결과가 같으므로 재시도하지 않고, 네트워크 오류·5xx만 재시도합니다.

### 댓글 모델
- 핀터레스트처럼 댓글을 최상위·대댓글 2단계로 고정했습니다. 대댓글에 답글을 달 때는 대상 사용자의 ID(`replyToUserId`)를 저장하고, 조회할 때 `$lookup`으로 username을 붙입니다. 닉네임이 바뀌어도 멘션이 어긋나지 않게 하기 위해서입니다.

## 트러블슈팅

**refresh token 동시 사용 레이스 컨디션**
`/auth/refresh`가 `findOne`으로 조회한 뒤 `deleteOne`으로 지우는 구조라, 같은 토큰으로 동시에 요청하면 둘 다 성공할 수 있다고 의심했습니다. 동시 요청 스크립트로 재현해 두 요청이 모두 200을 받고 새 토큰이 2개 생기는 것을 확인했습니다. 조회와 삭제를 `findOneAndDelete` 하나로 합쳐, 수정 후에는 반복 실행해도 200 + 403만 나오는 것을 확인했습니다.

**업로드 입력 검증**
multer에 크기·형식 제한이 없어 파일 전체가 메모리에 올라갔고, 이미지가 아닌 파일은 sharp 예외로 500이 났습니다. 로컬에서 50MB 파일을 올리면 서버 메모리 최고치가 약 85MB 늘어나는 것을 측정했습니다. 크기 제한과 형식 검사를 추가하고 413/415/400으로 응답을 구분해, 50MB 파일은 약 0.2초 만에 413으로 거부됩니다.

**Masonry 그리드가 변경을 반영하지 않던 문제**
핀 수정이나 보드 저장 후 새로고침 전까지 화면이 바뀌지 않았습니다. 처음엔 캐시 무효화를 의심했지만 무효화는 정상이었고, 원인은 "배열 길이가 늘었는가"로 새 항목을 판단하던 그리드 로직이었습니다. 무한 쿼리는 이미 불러온 페이지 수만큼만 다시 받아 오므로, 앞쪽에 핀이 끼어도 개수가 같아 변경을 놓쳤습니다. 이미 그린 키 목록이 새 목록 앞부분과 일치하는지 비교하고, 기존 항목은 최신 데이터로 병합하도록 바꿔 해결했습니다.

**그 밖의 입력 검증**
- 핀 링크가 `javascript:` 스킴을 통과하던 문제 → `http:`/`https:`만 허용하는 `isValidLink`로 생성·수정 공통 검증
- 보드 이름이 공백만 있어도 저장되고, 문자열이 아니면 500이 나던 문제 → 타입 검사 후 `trim()`한 값으로 검증·저장

## CI/CD

`.github/workflows/deploy.yml`

- **PR·push 공통(CI)**: 클라이언트 lint(oxlint) + 빌드, 서버 의존성 설치 + 전체 파일 문법 검사
- **main push(CD)**: CI를 통과하면 SSH로 서버에 접속해
  1. `git pull` 후 `server/package-lock.json`이 바뀐 경우에만 `npm ci`
  2. `pm2 restart`로 API 서버 재시작
  3. 빌드된 클라이언트를 `rsync`로 Nginx 루트에 반영
  4. 배포된 API에 헬스 체크 요청을 보내 실패하면 워크플로를 실패로 표시

서버 쪽은 Nginx가 `/api`를 `127.0.0.1:4000`으로 프록시하고 4000번 포트는 외부에 열지 않습니다. 인증서는 certbot으로 발급·자동 갱신하고, 방화벽은 OCI 보안 목록과 서버 iptables 양쪽에서 80/443/22만 허용합니다.

## API 개요

| 경로 | 설명 |
|---|---|
| `POST /api/auth/{register,login,logout,refresh}` | 인증 |
| `GET·POST /api/pins`, `GET·PATCH·DELETE /api/pins/:id` | 핀 목록(커서), 생성(multipart), 상세, 수정, 삭제 |
| `POST·DELETE /api/pins/:id/likes`, `GET /api/pins/:id/likes/me` | 좋아요, 내 좋아요 여부 |
| `GET·POST /api/pins/:id/comments`, `GET .../:commentId/replies`, `DELETE .../:commentId` | 댓글, 대댓글 |
| `POST /api/boards`, `GET·PATCH·DELETE /api/boards/:id` | 보드 |
| `GET·POST /api/boards/:id/pins`, `DELETE /api/boards/:id/pins/:pinId` | 보드의 핀 |
| `GET /api/users/:username`, `.../boards`, `.../pins` | 프로필 |
| `GET /api/search/pins`, `GET /api/search/my_pins` | 검색 |

## 로컬 실행

사전 준비: Node.js(CI 기준 24), MongoDB Atlas 클러스터, Cloudflare R2 버킷

```bash
# 1) 서버
cd server
npm install
cp .env.example .env     # 값 채우기 (아래 환경변수 참고)
node index.js            # http://localhost:4000

# 2) 클라이언트 (새 터미널)
cd client
npm install
cp .env.example .env     # VITE_API_URL 확인
npm run dev              # http://localhost:5173
```

- 서버 CORS 허용 origin이 `http://localhost:5173`으로 고정되어 있어 개발 시 이 주소를 사용해야 합니다.
- 트랜잭션은 레플리카 셋이 필요하므로 Atlas를 사용합니다. 검색 기능을 쓰려면 `pins` 컬렉션에 `title`, `description`, `ownerId`를 포함한 Atlas Search 인덱스가 있어야 합니다.

### 환경변수 (값은 저장소에 포함하지 않습니다)

| 이름 | 용도 |
|---|---|
| `MONGODB_URI` | MongoDB Atlas 연결 문자열 |
| `JWT_ACCESS_TOKEN_SECRET` | access token 서명 키 |
| `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME`, `R2_PUBLIC_URL` | Cloudflare R2 접근 |
| `NODE_ENV` | `production`이면 refresh token 쿠키에 `secure`가 켜짐(HTTPS 전제) |
| `VITE_API_URL` (client) | API 기본 주소. 배포 빌드는 `/api` |

## 알려진 한계와 다음 계획

- 자동화된 테스트가 없습니다. 지금은 API 클라이언트(Thunder Client)와 재현 스크립트로 직접 확인하고 있습니다.
- 보드 저장 API는 핀 존재 확인과 삽입이 따로 실행되어, 그 사이에 핀이 삭제되면 짝 없는 연결 행이 남을 수 있습니다. 응답 단계에서 걸러내고 있지만 데이터 자체를 막지는 않습니다.
- Masonry 그리드는 항목 객체를 컬럼에 복사해 두는 구조라 동기화 처리가 복잡합니다. ID만 저장하고 렌더할 때 조회하는 구조로 바꾸는 것을 검토하고 있습니다.
- Google 로그인은 설계에는 포함했지만 구현은 보류했습니다.
