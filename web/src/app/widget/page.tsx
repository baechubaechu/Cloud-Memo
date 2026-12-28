"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { useAuth } from "@/app/providers";
import { DesktopWidget } from "@/components/widget/DesktopWidget";
import { loginPath } from "@/lib/appLinks";

/** 바탕화면 위젯 화면. Windows 위젯 프로그램(desktop-widget/)이 띄운다. */
export default function WidgetPage() {
  const { token, setToken } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!token) router.replace(loginPath("widget"));
  }, [router, token]);

  return token ? <DesktopWidget token={token} onUnauthorized={() => setToken(null)} /> : null;
}
