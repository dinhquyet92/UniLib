/**
 * Gửi hàng đợi lên máy chủ: ghi trước rồi mới gửi, đúng thứ tự quét, mỗi lúc một thẻ trình duyệt gửi
 * (docs/dac-ta/offline-desk.md, mục 3).
 */
import { deskSend } from '../desk-client';
import type { Problem, Sent } from '../send';
import { followUp } from './advice';
import { add, all, change, type Draft, next, remove, type Slip, type Staff } from './store';

const LOCK = 'unilib-quay-dong-bo';
export const PATIENCE_MS = 8_000;
/** API nhớ khoá idempotency 7 ngày; chừa một ngày để không gửi lại đúng lúc khoá vừa bị xoá. */
const KEY_DAYS = 6;
const MAX_FAILURES = 5;

/** Vì sao hàng đợi đang dừng. `null`: không dừng. */
export type Pause = 'offline' | 'login' | 'other-staff' | null;
interface Status {
  readonly pause: Pause;
  readonly syncing: boolean;
  /** Số lượt đã gửi bù từ khi bắt đầu mất mạng. */
  readonly sent: number;
}
let status: Status = { pause: null, syncing: false, sent: 0 };
export const statusNow = () => status;

const listeners = new Set<() => void>();
let channel: BroadcastChannel | undefined;
const tell = () => listeners.forEach((listener) => listener());
/** Báo mọi chỗ đang hiện hàng đợi, kể cả ở thẻ khác. */
function changed(fields: Partial<Status> = {}) {
  status = { ...status, ...fields };
  tell();
  channel?.postMessage(0);
}
export function listen(listener: () => void): () => void {
  channel ??= new BroadcastChannel('unilib-quay');
  channel.onmessage = tell;
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const supported = () => window.isSecureContext && 'serviceWorker' in navigator && 'locks' in navigator && 'indexedDB' in window;

export const patiently = <T>(method: 'GET' | 'POST', path: string, body?: object) => deskSend<T>(method, path, body, AbortSignal.timeout(PATIENCE_MS));

/** Không phải câu trả lời của UniLib: mất mạng, hết giờ, máy chủ đang nghỉ, hay trang chặn của Wi-Fi. */
export const unreachable = ({ status: code, code: reason, message }: Problem) =>
  code === 0 || code === 429 || code >= 500 || (code !== 401 && reason === undefined && message === undefined);

type Verdict =
  | { readonly kind: 'done'; readonly data: unknown }
  | { readonly kind: 'refused'; readonly problem: Problem }
  | { readonly kind: 'later'; readonly pause: Pause; readonly broken: boolean };

function judge(reply: Sent<unknown>, genuine: (data: unknown) => boolean): Verdict {
  // Trang đăng nhập Wi-Fi hay trả 200: chỉ tin khi đúng dạng câu trả lời của API.
  if (reply.ok) return genuine(reply.data) ? { kind: 'done', data: reply.data } : { kind: 'later', pause: 'offline', broken: false };
  const { problem } = reply;
  if (problem.status === 401) return { kind: 'later', pause: 'login', broken: false };
  return unreachable(problem) ? { kind: 'later', pause: 'offline', broken: problem.status === 500 } : { kind: 'refused', problem };
}
const has = (field: string) => (data: unknown) => typeof data === 'object' && data !== null && field in data;

async function attempt(slip: Slip): Promise<Verdict> {
  const { kind, barcode, card, key } = slip;
  let { personId } = slip;
  if (kind === 'checkout' && !personId) {
    const found = judge(await patiently('GET', `patrons?q=${encodeURIComponent(card ?? '')}`), Array.isArray);
    if (found.kind !== 'done') return found;
    personId = (found.data as { id: string; code: string | null }[]).find(({ code }) => code === card)?.id;
    if (!personId) return { kind: 'refused', problem: { status: 409, code: 'unknown_patron', message: `Không có bạn đọc nào mang mã thẻ ${card}` } };
  }
  await change(slip.seq, () => ({ tried: true })); // ghi trước khi gửi: gửi rồi mà tắt máy thì vẫn biết là chưa rõ kết quả
  return kind === 'checkout'
    ? judge(await patiently('POST', 'checkouts', { personId, barcode, requestKey: key }), has('loan'))
    : judge(await patiently('POST', 'checkins', { barcode, requestKey: key }), has('returned'));
}

/**
 * Ghi một lần quét. Trả về null khi lượt đã nằm trong máy và sẽ tự gửi sau; còn lại là câu trả lời của máy chủ, như khi
 * không có chế độ mất mạng.
 */
export async function record<T>(draft: Draft, staff: Staff): Promise<Sent<T> | null> {
  let added: Awaited<ReturnType<typeof add>>;
  try {
    added = await add(draft, staff);
  } catch (error) {
    // Máy không cất được (đầy đĩa, trình duyệt chặn): gửi thẳng, không để thủ thư tưởng là đã ghi.
    console.error(error);
    return direct<T>(draft);
  }
  if (added.ahead) {
    changed();
    void sync(staff);
    return null;
  }
  // Chưa báo cho màn hình: thường thì câu trả lời về ngay, báo sớm chỉ làm trang nháy.
  status = { ...status, sent: 0 };
  return navigator.locks.request(LOCK, async (): Promise<Sent<T> | null> => {
    const slip = await next(staff.id);
    if (slip?.key !== added.slip.key) return null; // thẻ khác vừa gửi hộ, hoặc có lượt chen trước
    const verdict = await attempt(slip);
    if (verdict.kind === 'later') {
      changed({ pause: verdict.pause });
      return null;
    }
    // Kết quả hiện ngay ở chỗ quét, nên không cần để lại gì trong máy. Không xoá được thì lần sau gửi lại đúng khoá cũ.
    await remove(slip.seq).catch(console.error);
    changed({ pause: null });
    return verdict.kind === 'done' ? { ok: true, data: verdict.data as T } : { ok: false, problem: verdict.problem };
  }).catch((error) => {
    console.error(error);
    changed();
    return null; // lượt đã nằm trong máy
  });
}

async function direct<T>({ kind, barcode, card, personId }: Draft): Promise<Sent<T>> {
  const unsaved = (problem: Problem): Problem =>
    unreachable(problem) ? { status: 409, message: 'CHƯA GHI ĐƯỢC: không nối được máy chủ và máy này cũng không cất được lượt quét. Hãy ghi ra giấy.' } : problem;
  if (kind === 'checkout' && !personId) return { ok: false, problem: unsaved({ status: 0, card }) };
  const reply = await patiently<T>('POST', kind === 'checkout' ? 'checkouts' : 'checkins', { personId, barcode, requestKey: crypto.randomUUID() });
  return reply.ok ? reply : { ok: false, problem: unsaved(reply.problem) };
}

/** Gửi mọi lượt đang chờ của người này. Đang có chỗ khác gửi thì thôi. Không bao giờ ném. */
export async function sync(staff: Staff): Promise<void> {
  try {
    await navigator.locks.request(LOCK, { ifAvailable: true }, async (lock) => {
      if (lock) await drain(staff);
    });
  } catch (error) {
    console.error(error); // lượt vẫn còn trong máy, lần sau gửi lại
  }
}

async function drain(staff: Staff) {
  let slip = await next(staff.id);
  if (!slip) return;
  const who = judge(await patiently('GET', 'offline'), has('staffId'));
  if (who.kind !== 'done') return changed({ pause: who.kind === 'later' ? who.pause : 'other-staff' }); // bị từ chối: người đang đăng nhập không giữ quầy
  if ((who.data as { staffId: string }).staffId !== staff.id) return changed({ pause: 'other-staff' });
  changed({ pause: null, syncing: true });
  try {
    await empty(staff, slip);
  } finally {
    changed({ syncing: false });
  }
}

async function empty(staff: Staff, first: Slip) {
  let slip: Slip | undefined = first;
  for (; slip; slip = await next(staff.id)) {
    if (slip.tried && Date.now() - Date.parse(slip.at) > KEY_DAYS * 86_400_000) {
      await change(slip.seq, () => ({ state: 'attention', code: 'uncertain', text: 'Đã thử gửi từ hơn 6 ngày trước mà chưa rõ kết quả' }));
      changed();
      continue;
    }
    const verdict = await attempt(slip);
    if (verdict.kind === 'later') {
      const failures = slip.failures + (verdict.broken ? 1 : 0);
      const stuck = failures >= MAX_FAILURES;
      await change(slip.seq, () => ({ failures, ...(stuck && { state: 'attention', code: 'broken', text: `Máy chủ báo lỗi ${failures} lần cho lượt này` }) }));
      if (stuck) {
        changed();
        continue;
      }
      return changed({ pause: verdict.pause });
    }
    const note = verdict.kind === 'done'
      ? followUp(slip, verdict.data)
      : { code: verdict.problem.code ?? 'refused', text: verdict.problem.message ?? `Máy chủ từ chối (${verdict.problem.status})` };
    if (note) await change(slip.seq, () => ({ ...note, state: 'attention' }));
    else await remove(slip.seq);
    changed({ sent: status.sent + 1 });
  }
}

/** Gửi lại một lượt trong "Cần xử lý". Lượt chưa rõ kết quả hoặc của người khác thì dùng khoá mới, vì khoá cũ không còn giá trị. */
export async function resend(slip: Slip, staff: Staff): Promise<void> {
  await change(slip.seq, ({ key, owner, code }) => ({
    state: 'waiting', code: undefined, text: undefined, failures: 0, tried: false, owner: staff.id, ownerName: staff.name,
    key: owner === staff.id && code !== 'uncertain' ? key : crypto.randomUUID(),
  }));
  changed();
  await sync(staff);
}

export async function dismiss({ seq }: Slip): Promise<void> {
  await remove(seq);
  changed();
}

/** Nhận các lượt đang chờ của thủ thư khác trên máy này. Giữ khoá để không giẫm lên thẻ đang gửi. */
export async function takeOver(owner: string, staff: Staff): Promise<void> {
  await navigator.locks.request(LOCK, async () => {
    for (const { seq, state, owner: by } of await all()) {
      if (state !== 'waiting' || by !== owner) continue;
      await change(seq, ({ tried, ownerName }) => (tried
        ? { state: 'attention', code: 'uncertain', text: `Có thể đã tới máy chủ dưới tên ${ownerName}` }
        : { owner: staff.id, ownerName: staff.name }));
    }
  });
  changed();
  await sync(staff);
}
