import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
// 글꼴은 앱에 포함해서 준다 (제3자 CDN 에 접속하지 않고, 오프라인에서도 같은 글꼴).
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "./globals.css";
import { AuthProvider } from "./providers";
import { THEME_SCRIPT } from "@/lib/themeScript";

const inter = Inter({ subsets: ["latin"], variable: "--font-ui", display: "swap" });
const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Cloud Memo",
  description: "개인 클라우드 메모 플랫폼 MVP",
  manifest: "/manifest.json",
  applicationName: "Cloud Memo",
  appleWebApp: {
    capable: true,
    title: "Cloud Memo",
    statusBarStyle: "default",
  },
  formatDetection: {
    telephone: false,
  },
  icons: {
    icon: [
      { url: "/icons/logo-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icons/logo-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: "/icons/logo-full-192.png", sizes: "192x192", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#101727",
  width: "device-width",
  initialScale: 1,
  // 핀치 줌은 접근성을 위해 허용 (maximumScale 제거)
  viewportFit: "cover",
  // 안드로이드: 키보드가 뜨면 화면 높이를 줄여서 커서와 아래쪽이 키보드에 가리지 않게 한다.
  interactiveWidget: "resizes-content",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className={`${inter.variable} ${jetbrains.variable} min-h-dvh bg-paper`}>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
