type Raw = Record<string, string | string[] | undefined>;
export type SearchParams = Promise<Raw>;

export interface Paging {
  /** Chữ đầu đã kiểm: 'a'..'z', '0-9', 'khac' hoặc undefined. */
  readonly letter: string | undefined;
  readonly cursor: string | undefined;
  /** Các con trỏ của những trang đã đi qua, ngăn bằng dấu chấm. */
  readonly back: string | undefined;
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** Chỉ nhận đúng dạng mình đã phát ra; giá trị lạ coi như không có (API còn kiểm lần nữa). */
export async function paging(searchParams: SearchParams): Promise<Paging> {
  const raw = await searchParams;
  const letter = first(raw['bat-dau']);
  const cursor = first(raw.trang);
  const back = first(raw.lui);
  return {
    letter: letter && /^(?:[a-z]|0-9|khac)$/.test(letter) ? letter : undefined,
    cursor: cursor && /^[A-Za-z0-9_-]{1,600}$/.test(cursor) ? cursor : undefined,
    back: back && /^[A-Za-z0-9_.-]{1,3000}$/.test(back) ? back : undefined,
  };
}

export const firstOf = first;
export const rawOf = async (searchParams: SearchParams): Promise<Raw> => searchParams;
