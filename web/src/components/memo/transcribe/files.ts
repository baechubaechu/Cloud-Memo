// 글로 바꾸는 데 쓰는 파일의 주소와 크기. 내용은 web/fetch-stt.mjs 가 받아 둔다.
import { commit, files } from "../../../../stt-files.json";

const VERSION = commit.slice(0, 8);

/** 받은 모델을 두는 브라우저 보관함. 버전이 바뀌면 옛것은 지운다. */
export const STT_CACHE_PREFIX = "stt-";
export const STT_CACHE = STT_CACHE_PREFIX + VERSION;

export type SttFile = keyof typeof files;
export const MODEL: SttFile = "ko.tzf.gz";

export const sttUrl = (name: SttFile) => `/stt/${VERSION}/${name}`;
export const sttSize = (name: SttFile) => files[name].size;

/** 모델을 이 기기에 이미 받았는지. */
export async function hasModel(): Promise<boolean> {
  try {
    return !!(await (await caches.open(STT_CACHE)).match(sttUrl(MODEL)));
  } catch {
    return false;
  }
}
