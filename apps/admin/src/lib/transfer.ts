import type { Upload } from './online';
import { type Problem, send, type Sent } from './send';

/** Chờ trước mỗi lần gửi lại một phần, khoảng nửa phút tất cả. Lâu hơn thì hỏi thủ thư. */
const WAITS = [1_000, 2_000, 4_000, 8_000, 15_000];
export type Outcome = { readonly upload: Upload } | { readonly problem: Problem } | 'aborted';

/** Xem nhanh trước khi gửi, để không mất công tải một tệp chắc chắn bị từ chối. Máy chủ vẫn kiểm lại. */
export async function checkFile(file: File, maxBytes: number): Promise<string | null> {
  if (file.size === 0) return 'Tệp trống.';
  if (file.size > maxBytes) return `Tệp lớn hơn ${maxBytes / 1024 / 1024} MB. Hãy giảm dung lượng hoặc tách thành nhiều tệp.`;
  const head = await file.slice(0, 5).text().catch(() => null);
  if (head === null) return 'Không đọc được tệp này. Hãy chọn lại.';
  return head === '%PDF-' ? null : 'Tệp này không phải PDF. Hãy mở bằng phần mềm gốc rồi xuất ra PDF.';
}

/**
 * Gửi tệp từng phần, tiếp từ phần máy chủ đã nhận. Đứt mạng thì tự gửi lại phần đang dở; hết lượt thì trả về
 * problem và gọi lại hàm này để gửi tiếp. Dùng XMLHttpRequest vì fetch không báo được tiến độ gửi.
 */
export async function transfer(upload: Upload, file: File, signal: AbortSignal, onProgress: (bytes: number) => void): Promise<Outcome> {
  const { id, partSize } = upload;
  const parts = Math.ceil(upload.size / partSize);
  let now = upload;
  let failures = 0;
  while (now.state === 'receiving') {
    const n = now.received + 1;
    const from = now.received * partSize;
    onProgress(from);
    const sent = n > parts
      ? await send<Upload>('POST', `uploads/${id}/finish`)
      : await sendPart(`uploads/${id}/parts/${n}`, file.slice(from, from + partSize), signal, (bytes) => onProgress(from + bytes));
    if (signal.aborted) return 'aborted';
    if (sent.ok) {
      now = sent.data;
      failures = 0;
      continue;
    }
    const { problem } = sent;
    const wait = WAITS[failures++];
    if (wait === undefined || (problem.status !== 0 && problem.status < 500 && problem.code !== 'order')) return { problem };
    if (problem.code === 'order') now = { ...now, received: problem.received as number };
    else await pause(wait, signal);
    if (signal.aborted) return 'aborted';
  }
  return { upload: now };
}

function sendPart(path: string, part: Blob, signal: AbortSignal, onProgress: (bytes: number) => void): Promise<Sent<Upload>> {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    request.open('PUT', `/api/bien-muc/${path}`);
    request.setRequestHeader('x-unilib', '1');
    request.setRequestHeader('content-type', 'application/octet-stream');
    request.timeout = 280_000; // dưới giới hạn 5 phút mỗi yêu cầu của Next.js
    request.upload.onprogress = ({ loaded }) => onProgress(Math.min(loaded, part.size));
    request.onloadend = () => {
      signal.removeEventListener('abort', abort);
      let data = {};
      try { data = JSON.parse(request.responseText); } catch { /* đứt mạng: không có trả lời */ }
      resolve(request.status >= 200 && request.status < 300 ? { ok: true, data: data as Upload } : { ok: false, problem: { ...data, status: request.status } });
    };
    signal.addEventListener('abort', abort);
    request.send(part);
  });
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  const done = () => (clearTimeout(timer), signal.removeEventListener('abort', done), resolve());
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', done);
});
