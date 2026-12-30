/** 앱이 알려 준 투명도(%). 다른 말이면 null. */
export function transparencyFrom(message: unknown): number | null {
  const found = typeof message === "string" ? /^transparency:(\d{1,3})$/.exec(message) : null;
  return found ? Number(found[1]) : null;
}
