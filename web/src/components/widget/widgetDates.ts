// 위젯 달력의 날짜 계산. 날짜는 전부 이 기기 시간대의 `YYYY-MM-DD` 문자열로 다룬다.

export function dateKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export type MonthCell = { key: string; day: number; inMonth: boolean };

/** 일요일부터 시작하는 달력 칸. 앞뒤 달의 날짜로 주를 채운다. */
export function monthCells(year: number, month: number): MonthCell[] {
  const lead = new Date(year, month, 1).getDay();
  const days = new Date(year, month + 1, 0).getDate();
  const total = Math.ceil((lead + days) / 7) * 7;
  return Array.from({ length: total }, (_, index) => {
    const date = new Date(year, month, index - lead + 1);
    return { key: dateKey(date), day: date.getDate(), inMonth: date.getMonth() === month };
  });
}
