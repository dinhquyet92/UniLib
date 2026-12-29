/** Tháng dạng yyyy-mm, theo giờ Việt Nam như mọi số liệu ngày của module. */
export type Month = string;

export const MAX_MONTHS = 36;

export const isMonth = (value: unknown): value is Month => typeof value === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(value);
export const addMonths = (month: Month, count: number): Month => {
  const [year, at] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, at - 1 + count, 1)).toISOString().slice(0, 7);
};
/** Số tháng từ `from` tới `to`, tính cả hai đầu; không dương nếu ngược. */
export const monthCount = (from: Month, to: Month): number => {
  const [a, b] = [from, to].map((m) => Number(m.slice(0, 4)) * 12 + Number(m.slice(5))) as [number, number];
  return b - a + 1;
};
export const monthList = (from: Month, to: Month): Month[] => Array.from({ length: monthCount(from, to) }, (_, i) => addMonths(from, i));
export const firstDay = (month: Month): string => `${month}-01`;
export const lastDay = (month: Month): string => {
  const [year, at] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(year, at, 0)).toISOString().slice(0, 10);
};
