// 음성 녹음 (MediaRecorder). 녹음이 끝나면 파일 하나로 만들어 onRecorded 로 넘긴다.
// Workbench 에서 분리 — 녹음 상태는 다른 편집 상태와 얽히지 않는다.

import { useCallback, useEffect, useRef, useState } from "react";
import { keepAwake } from "@/lib/keepAwake";
import { backUpRecording } from "./recordingBackup";

/** 말소리에 넉넉한 음질. 한 시간에 webm 은 약 15MB, mp4(아이폰)는 약 30MB. 정하지 않으면 기기에 따라 네 배까지 커진다. */
const BITS = { opus: 32_000, other: 64_000 };
/** 이만큼마다 소리를 받아 기기에 적어 둔다. 앱이 꺼졌을 때 잃는 것은 마지막 몇 초뿐이다. */
const SLICE_MS = 5_000;

type Options = {
  /** 녹음이 끝나 만들어진 파일. 올렸으면 true. 항상 최신 콜백을 부른다(녹음 중 노트를 바꿨다면 바뀐 노트). */
  onRecorded: (file: File) => Promise<boolean>;
  /** 올리지도 기기에 남기지도 못한 녹음. 파일로라도 건넨다. */
  onLost: (file: File) => void;
  noteId: () => string | undefined;
  /** 브라우저가 녹음을 지원하지 않을 때 보여줄 문구. */
  onUnsupported: (message: string) => void;
  /** 마이크 권한 거부 등 녹음 시작 실패. */
  onError: (error: unknown) => void;
};

export function useAudioRecorder(options: Options) {
  const [isRecording, setIsRecording] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  const releaseStream = () => {
    recordingStreamRef.current?.getTracks().forEach((t) => t.stop());
    recordingStreamRef.current = null;
  };

  // 페이지를 떠나면 진행 중인 녹음 스트림을 반드시 정리.
  useEffect(() => {
    return () => {
      try {
        mediaRecorderRef.current?.stop();
      } catch {
        /* noop */
      }
      releaseStream();
      mediaRecorderRef.current = null;
    };
  }, []);

  const start = useCallback(async () => {
    if (mediaRecorderRef.current) return;
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      callbacksRef.current.onUnsupported("이 브라우저는 음성 녹음을 지원하지 않습니다.");
      return;
    }
    if (typeof window === "undefined" || typeof window.MediaRecorder === "undefined") {
      callbacksRef.current.onUnsupported("이 브라우저는 MediaRecorder를 지원하지 않습니다.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordingStreamRef.current = stream;
      // 가능한 mime 우선순위 (브라우저별 호환).
      const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
      const mime = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || "";
      const audioBitsPerSecond = mime.includes("mp4") ? BITS.other : BITS.opus;
      const rec = new MediaRecorder(stream, { audioBitsPerSecond, ...(mime ? { mimeType: mime } : {}) });
      const type = (rec.mimeType || mime || "audio/webm").split(";")[0];
      const ext = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
      const name = `recording-${new Date().toISOString().replace(/[:.]/g, "-")}.${ext}`;
      const chunks: Blob[] = [];
      const backup = backUpRecording(callbacksRef.current.noteId(), { type, name });
      const release = keepAwake("record");
      rec.ondataavailable = (ev) => {
        if (!ev.data?.size) return;
        chunks.push(ev.data);
        backup.add(ev.data);
      };
      rec.onstop = async () => {
        release();
        releaseStream();
        mediaRecorderRef.current = null;
        setIsRecording(false);
        const file = new File(chunks, name, { type });
        const saved = !file.size || (await callbacksRef.current.onRecorded(file).catch(() => false));
        if (!(await backup.done(saved)) && !saved) callbacksRef.current.onLost(file);
      };
      mediaRecorderRef.current = rec;
      rec.start(SLICE_MS);
      setIsRecording(true);
    } catch (e) {
      callbacksRef.current.onError(e);
      releaseStream();
    }
  }, []);

  const stop = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    try {
      rec.stop();
    } catch {
      /* noop */
    }
  }, []);

  return { isRecording, start, stop };
}
