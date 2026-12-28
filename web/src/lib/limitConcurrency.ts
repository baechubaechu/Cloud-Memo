/**
 * items 를 한 번에 limit 개까지만 처리한다. 서버의 DB 연결은 십여 개라, 노트 수백 개를 한꺼번에
 * 요청하면 다른 요청(노트 목록 등)까지 막힌다. 결과 순서는 items 와 같고, 실패해도 나머지는 계속한다.
 */
export async function settleLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const at = next++;
      try {
        results[at] = { status: "fulfilled", value: await work(items[at]) };
      } catch (reason) {
        results[at] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** 서버에 여러 노트를 한 번에 읽거나 고칠 때 쓰는 동시 요청 수. */
export const NOTE_REQUESTS_AT_ONCE = 4;
