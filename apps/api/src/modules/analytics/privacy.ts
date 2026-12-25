/** Nhóm người nhỏ hơn mức này thì không hiện số (docs/dac-ta/analytics.md, mục 3). */
export const SMALL = 5;

/** null: từ 1 đến 4, không hiện. 0 thì hiện, vì không chỉ ra ai. */
export const masked = (n: number): number | null => (n > 0 && n < SMALL ? null : n);

/**
 * Ẩn số của các nhóm nhỏ. Tổng được hiện ở chỗ khác, nên nếu chỉ một nhóm bị ẩn thì trừ ra được: khi đó ẩn thêm
 * nhóm nhỏ nhất kế tiếp.
 */
export function maskGroups<T extends { readonly count: number }>(groups: readonly T[]): (Omit<T, 'count'> & { count: number | null })[] {
  const out: (Omit<T, 'count'> & { count: number | null })[] = groups.map(({ count, ...group }) => ({ ...group, count: masked(count) }));
  if (out.filter((g) => g.count === null).length === 1) {
    const next = out.filter((g) => g.count !== null && g.count > 0).sort((a, b) => a.count! - b.count!)[0];
    if (next) next.count = null;
  }
  return out;
}
