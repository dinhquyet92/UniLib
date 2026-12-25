/**
 * Hàng đợi mượn trả trong IndexedDB của máy quầy (docs/dac-ta/offline-desk.md, mục 6). Chỉ lo cất và lấy; gửi ở sync.ts.
 * IndexedDB tách theo tên miền nên hai trường không bao giờ thấy hàng đợi của nhau.
 */
export interface Draft {
  readonly kind: 'checkout' | 'checkin';
  readonly barcode: string;
  /** Mã trên thẻ, khi cho mượn. */
  readonly card?: string | null;
  /** Có khi đã mở hồ sơ bạn đọc lúc còn mạng. */
  readonly personId?: string;
  /** Chỉ lưu khi bạn đọc không có mã thẻ. */
  readonly name?: string;
}
export interface Slip extends Draft {
  /** Thứ tự quét. */
  readonly seq: number;
  /** Khoá idempotency. */
  readonly key: string;
  readonly at: string;
  readonly owner: string;
  readonly ownerName: string;
  /** Đã từng gửi đi, nên máy chủ có thể đã ghi dù chưa thấy trả lời. */
  readonly tried: boolean;
  /** Số lần máy chủ báo lỗi 500 cho lượt này. */
  readonly failures: number;
  readonly state: 'waiting' | 'attention';
  readonly code?: string;
  readonly text?: string;
}
export interface Staff {
  readonly id: string;
  readonly name: string;
}

let opened: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('unilib-quay', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('slip', { keyPath: 'seq', autoIncrement: true });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const forget = () => { opened = undefined; };
      db.onclose = forget;
      db.onversionchange = () => { db.close(); forget(); };
      resolve(db);
    };
  }).catch((error) => {
    opened = undefined;
    throw error;
  });
  return opened;
}

/** Chỉ xong khi giao dịch đã nằm trên đĩa: báo "đã ghi" rồi mà mất điện thì lượt vẫn còn. */
async function run<T>(mode: IDBTransactionMode, work: (slips: IDBObjectStore, give: (value: T) => void) => void): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction('slip', mode, { durability: mode === 'readwrite' ? 'strict' : 'default' });
    let value: T;
    tx.oncomplete = () => resolve(value);
    tx.onabort = tx.onerror = () => reject(tx.error);
    work(tx.objectStore('slip'), (given) => { value = given; });
  });
}

/** Theo thứ tự quét. */
export const all = () => run<Slip[]>('readonly', (slips, give) => {
  const request = slips.getAll() as IDBRequest<Slip[]>;
  request.onsuccess = () => give(request.result);
});

export const next = async (owner: string) => (await all()).find((slip) => slip.state === 'waiting' && slip.owner === owner);

/**
 * Thêm một lượt. `ahead`: người này còn lượt khác đang chờ, nên lượt này phải xếp hàng. Quét hai lần liền cùng một cuốn khi
 * đang chờ thì trả lại lượt đã có: đầu đọc mã vạch hay nhả hai lần.
 */
export const add = (draft: Draft, staff: Staff) => run<{ slip: Slip; ahead: boolean }>('readwrite', (slips, give) => {
  const seen = slips.getAll() as IDBRequest<Slip[]>;
  seen.onsuccess = () => {
    const waiting = seen.result.filter((slip) => slip.state === 'waiting' && slip.owner === staff.id);
    const last = waiting.filter(({ barcode }) => barcode === draft.barcode).at(-1);
    if (last && last.kind === draft.kind && (last.card ?? last.personId) === (draft.card ?? draft.personId)) return give({ slip: last, ahead: true });
    const slip: Omit<Slip, 'seq'> = {
      ...draft, key: crypto.randomUUID(), at: new Date().toISOString(), owner: staff.id, ownerName: staff.name, tried: false, failures: 0, state: 'waiting',
    };
    const added = slips.add(slip);
    added.onsuccess = () => give({ slip: { ...slip, seq: added.result as number }, ahead: waiting.length > 0 });
  };
});

/** Sửa một lượt nếu nó còn đó; trả về bản mới, hoặc undefined nếu thẻ khác vừa xử lý xong nó. */
export const change = (seq: number, fields: (slip: Slip) => Partial<Slip>) => run<Slip | undefined>('readwrite', (slips, give) => {
  const found = slips.get(seq) as IDBRequest<Slip | undefined>;
  found.onsuccess = () => {
    if (!found.result) return;
    const slip = { ...found.result, ...fields(found.result) };
    slips.put(slip);
    give(slip);
  };
});

export const remove = (seq: number) => run<void>('readwrite', (slips) => { slips.delete(seq); });
