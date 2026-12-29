"use client";

import { useEffect, useState } from "react";

import { api } from "@/lib/api";
import { authHeaders } from "@/lib/folderUnlock";
import { loadFile } from "@/lib/offlineApi";

export function AuthenticatedImagePreview({
  attachmentId,
  token,
  caption,
}: {
  attachmentId: string;
  token: string;
  caption: string;
}) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let revoke: string | null = null;
    let closed = false;
    (async () => {
      const resp = await fetch(api.attachmentThumbnailUrl(attachmentId), {
        headers: authHeaders(token),
      }).catch(() => null);
      // 연결이 없거나 아직 올리지 못한 사진이면 기기에 둔 원본을 쓴다.
      const blob = resp?.ok ? await resp.blob() : await loadFile(token, undefined, attachmentId);
      if (!blob || closed) return;
      const url = URL.createObjectURL(blob);
      revoke = url;
      setSrc(url);
    })();
    return () => {
      closed = true;
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [attachmentId, token]);

  if (!src) return <div className="h-32 animate-pulse rounded-xl bg-ink-900/5" />;
  return (
    <figure className="space-y-1">
      <img src={src} alt={caption} className="w-full rounded-xl border border-ink-900/10 object-cover" />
      <figcaption className="text-[11px] text-ink-900/55">{caption}</figcaption>
    </figure>
  );
}
