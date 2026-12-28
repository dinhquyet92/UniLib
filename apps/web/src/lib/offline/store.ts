// Kho IndexedDB của đọc offline: khoá thiết bị, khối trang đã mã hoá, danh sách cuốn, cài đặt, hàng chờ sự kiện đọc.
// Khoá AES giải mã trang KHÔNG bao giờ vào đây; nó chỉ nằm trong RAM (cache.ts).
import { blockKey, type Book, DEFAULT_LIMIT_MB } from './policy';

const NAME = 'unilib-offline';

export interface DeviceRecord {
  readonly id: string;
  readonly seq: number;
  readonly name: string;
}
export interface Settings {
  readonly enabled: boolean;
  readonly limitMb: number;
  /** Trần do trường đặt, lần cuối máy chủ báo. */
  readonly maxMb: number;
}
export interface ReadEvent {
  readonly fileId: string;
  readonly page: number;
  readonly at: number;
  readonly key: string;
}

const DEFAULTS: Settings = { enabled: true, limitMb: DEFAULT_LIMIT_MB, maxMb: 2048 };

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('kv');
      db.createObjectStore('blocks');
      db.createObjectStore('books', { keyPath: 'fileId' });
      db.createObjectStore('events', { autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Chạy một giao dịch; chỉ resolve khi giao dịch hoàn tất, nên lỗi quota (abort) hiện ra thành reject. */
async function run<T>(stores: string | string[], mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T> | T): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let value: T;
      const made = work(tx);
      if (made instanceof IDBRequest) made.onsuccess = () => (value = made.result);
      else value = made;
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new DOMException('Giao dịch bị huỷ', 'AbortError'));
    });
  } finally {
    db.close();
  }
}

export const kvGet = <T>(key: string) => run<T | undefined>('kv', 'readonly', (tx) => tx.objectStore('kv').get(key));
export const kvSet = (key: string, value: unknown) => run('kv', 'readwrite', (tx) => tx.objectStore('kv').put(value, key));
export const kvDel = (key: string) => run('kv', 'readwrite', (tx) => tx.objectStore('kv').delete(key));

export const getDevice = () => kvGet<DeviceRecord>('device');
export const setDevice = (device: DeviceRecord) => kvSet('device', device);
export const getDeviceKey = () => kvGet<CryptoKey>('devkey');
export const getLastOnline = () => kvGet<number>('lastOnline');
export const touchOnline = (now = Date.now()) => kvSet('lastOnline', now);

export async function getSettings(): Promise<Settings> {
  return { ...DEFAULTS, ...(await kvGet<Partial<Settings>>('settings')) };
}
export async function setSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await kvSet('settings', next);
  return next;
}

export const getBlock = (fileId: string, page: number) =>
  run<ArrayBuffer | undefined>('blocks', 'readonly', (tx) => tx.objectStore('blocks').get(blockKey(fileId, page)));
export const putBlock = (fileId: string, page: number, block: ArrayBuffer) =>
  run('blocks', 'readwrite', (tx) => tx.objectStore('blocks').put(block, blockKey(fileId, page)));
export const delBlock = (fileId: string, page: number) =>
  run('blocks', 'readwrite', (tx) => tx.objectStore('blocks').delete(blockKey(fileId, page)));

export const listBooks = () => run<Book[]>('books', 'readonly', (tx) => tx.objectStore('books').getAll());
export const getBook = (fileId: string) => run<Book | undefined>('books', 'readonly', (tx) => tx.objectStore('books').get(fileId));
export const putBook = (book: Book) => run('books', 'readwrite', (tx) => tx.objectStore('books').put(book));

/** Xoá mọi khối của một cuốn rồi bản ghi cuốn. */
export async function deleteBook(fileId: string): Promise<void> {
  await run(['blocks', 'books'], 'readwrite', (tx) => {
    tx.objectStore('blocks').delete(IDBKeyRange.bound(`${fileId}:`, `${fileId}:\uffff`));
    tx.objectStore('books').delete(fileId);
  });
}

/** Xoá mọi đệm (khối, cuốn, sự kiện chờ). Giữ khoá thiết bị và cài đặt. */
export async function clearCache(): Promise<void> {
  await run(['blocks', 'books', 'events'], 'readwrite', (tx) => {
    tx.objectStore('blocks').clear();
    tx.objectStore('books').clear();
    tx.objectStore('events').clear();
  });
}

/** Quên cả thiết bị (bị thu hồi, hoặc bản chép bị phát hiện): xoá đệm và khoá. */
export async function forgetDevice(): Promise<void> {
  await clearCache();
  await run('kv', 'readwrite', (tx) => {
    tx.objectStore('kv').delete('device');
    tx.objectStore('kv').delete('devkey');
    tx.objectStore('kv').delete('pending');
  });
}

export const addEvent = (event: ReadEvent) => run('events', 'readwrite', (tx) => tx.objectStore('events').add(event));
export async function listEvents(): Promise<{ id: number; event: ReadEvent }[]> {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const out: { id: number; event: ReadEvent }[] = [];
      const cursor = db.transaction('events').objectStore('events').openCursor();
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (!at) return resolve(out);
        out.push({ id: at.key as number, event: at.value as ReadEvent });
        at.continue();
      };
      cursor.onerror = () => reject(cursor.error);
    });
  } finally {
    db.close();
  }
}
export const deleteEvents = (ids: readonly number[]) =>
  run('events', 'readwrite', (tx) => {
    for (const id of ids) tx.objectStore('events').delete(id);
  });
export const countEvents = () => run<number>('events', 'readonly', (tx) => tx.objectStore('events').count());
