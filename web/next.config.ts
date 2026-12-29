import type { NextConfig } from "next";
import withPWAInit from "@ducanh2912/next-pwa";

const withPWA = withPWAInit({
  dest: "public",
  disable: process.env.NODE_ENV === "development",
  register: true,
  // 기본값은 연결이 돌아오면 화면을 새로 고친다. 그때 쓰던 글자와 커서가 사라지므로 끈다 (동기화는 앱이 한다).
  reloadOnOnline: false,
  // 기본 설정은 `/api/*` GET 응답과 다른 출처 응답을 서비스 워커 캐시에 (평문으로)
  // 저장한다. 노트 본문·첨부가 기기에 남게 되므로 둘 다 네트워크 전용으로 덮어쓴다.
  // 기기에 남기는 것은 암호화 보관소(src/lib/offlineStore.ts)만 담당한다.
  extendDefaultRuntimeCaching: true,
  workboxOptions: {
    runtimeCaching: [
      {
        urlPattern: ({ sameOrigin, url }) => sameOrigin && url.pathname.startsWith("/api/"),
        handler: "NetworkOnly",
        options: { cacheName: "apis" },
      },
      {
        urlPattern: ({ sameOrigin }) => !sameOrigin,
        handler: "NetworkOnly",
        options: { cacheName: "cross-origin" },
      },
    ],
  },
});

const nextConfig: NextConfig = {
  // 화면은 전부 브라우저에서 돈다 (서버 기능을 쓰지 않는다). 빌드 결과는 `out/` 의 정적
  // 파일이고, 배포에서는 Caddy 가 그 파일을 직접 주면서 `/api/*` 만 API 로 넘긴다.
  output: "export",
  reactStrictMode: true,
};

export default withPWA(nextConfig);
