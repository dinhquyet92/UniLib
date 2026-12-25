'use client';
import { useEffect, useState } from 'react';
import type { Sent } from '../send';
import { all, type Draft, type Slip, type Staff } from './store';
import { listen, record, statusNow, supported, sync } from './sync';

const RETRY_MS = 10_000;
const STAFF = 'unilib.quay.thu-thu';
/** Trang mất mạng chỉ ghi dưới tên người dùng quầy gần nhất trong khoảng này. */
const SHIFT_MS = 12 * 3_600_000;

/** Trang máy chủ đưa xuống: cờ của trường và người đang đăng nhập. */
export interface DeskMode {
  readonly enabled: boolean;
  readonly staff: Staff;
}

/** Dùng ở trang quầy lúc có mạng: nhớ người dùng cho trang mất mạng, và cài hay gỡ service worker theo cờ. */
export function useDeskMode({ enabled, staff }: DeskMode): { active: boolean; unsupported: boolean } {
  const [able, setAble] = useState<boolean | null>(null); // chỉ trình duyệt mới biết, nên lần vẽ đầu chưa rõ
  useEffect(() => {
    const ok = supported();
    setAble(ok);
    if (!ok) return;
    if (!enabled) {
      localStorage.removeItem(STAFF);
      void uninstall().catch(console.error);
      return;
    }
    localStorage.setItem(STAFF, JSON.stringify({ ...staff, at: Date.now() }));
    void install().catch(console.error);
    const leave = (event: SubmitEvent) => {
      if ((event.target as HTMLFormElement).action.endsWith('/api/auth/logout')) localStorage.removeItem(STAFF);
    };
    document.addEventListener('submit', leave);
    return () => document.removeEventListener('submit', leave);
  }, [enabled, staff.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return { active: enabled && able === true, unsupported: enabled && able === false };
}

async function install() {
  void navigator.storage?.persist?.();
  const known = await navigator.serviceWorker.getRegistration('/quay');
  if (known?.active) known.active.postMessage('lam-moi');
  await navigator.serviceWorker.register('/sw.js', { scope: '/quay' });
}
async function uninstall() {
  await (await navigator.serviceWorker.getRegistration('/quay'))?.unregister();
  await caches.delete('unilib-quay-v1');
}

/** Người dùng quầy gần nhất ở máy này, cho trang mất mạng. */
export function lastStaff(): Staff | null {
  try {
    const { id, name, at } = JSON.parse(localStorage.getItem(STAFF) ?? 'null') ?? {};
    return typeof id === 'string' && Date.now() - at < SHIFT_MS ? { id, name } : null;
  } catch {
    return null;
  }
}

/** Hàng đợi của máy này, và tự gửi lại khi còn lượt chờ. Chạy cả khi trường đã tắt cờ, để không bỏ rơi lượt nào. */
export function useQueue(staff: Staff) {
  const [slips, setSlips] = useState<readonly Slip[]>([]);
  const [status, setStatus] = useState(statusNow);
  const waiting = slips.filter(({ state, owner }) => state === 'waiting' && owner === staff.id).length;
  const ready = typeof window !== 'undefined' && supported();
  useEffect(() => {
    if (!ready) return;
    const load = () => {
      setStatus(statusNow());
      all().then(setSlips, console.error);
    };
    load();
    void sync(staff);
    return listen(load);
  }, [ready, staff.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!waiting) return;
    const again = () => void sync(staff);
    const timer = setInterval(again, RETRY_MS);
    window.addEventListener('online', again);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', again);
    };
  }, [waiting > 0, staff.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...status, waiting, attention: slips.filter(({ state }) => state === 'attention'), others: othersIn(slips, staff.id) };
}
export type Queue = ReturnType<typeof useQueue>;

function othersIn(slips: readonly Slip[], me: string) {
  const people = new Map<string, { owner: string; name: string; count: number }>();
  for (const { state, owner, ownerName } of slips) {
    if (state === 'waiting' && owner !== me) people.set(owner, { owner, name: ownerName, count: (people.get(owner)?.count ?? 0) + 1 });
  }
  return [...people.values()];
}

export type Recorder = <T>(draft: Draft) => Promise<Sent<T> | null>;
export const recorder = (staff: Staff): Recorder => (draft) => record(draft, staff);
