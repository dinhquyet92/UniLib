'use client';
import { useState } from 'react';
import { explain, sendTo } from '../lib/send';
import type { BrandImageKeys } from '../lib/settings';

type Kind = keyof BrandImageKeys;
interface Status { readonly id: string; readonly state: 'queued' | 'done' | 'rejected'; readonly problem: string | null }

const KINDS: { kind: Kind; label: string; hint: string; mb: number }[] = [
  { kind: 'logo', label: 'Logo', hint: 'Hiện ở đầu cổng bạn đọc, cạnh tên thư viện. PNG hoặc SVG nền trong là đẹp nhất.', mb: 1 },
  { kind: 'favicon', label: 'Biểu tượng trình duyệt', hint: 'Ảnh vuông, hiện ở thẻ trình duyệt.', mb: 1 },
  { kind: 'hero', label: 'Ảnh trang chủ', hint: 'Ảnh ngang, nằm dưới lớp màu chính ở trang chủ cổng bạn đọc.', mb: 5 },
];
const WAIT_MS = 1_000;
const TRIES = 120;

/** Tải ảnh lên, chờ máy chủ quét và vẽ lại, rồi gắn vào bản nháp. */
export function BrandImages({ images, disabled, onChange }: { images: BrandImageKeys; disabled: boolean; onChange: (kind: Kind, imageId: string | null) => Promise<void> }) {
  const [working, setWorking] = useState<Kind | null>(null);
  const [problem, setProblem] = useState<{ kind: Kind; text: string } | null>(null);

  async function upload(kind: Kind, file: File, mb: number) {
    setProblem(null);
    if (file.size > mb * 1024 * 1024) return setProblem({ kind, text: `Ảnh tối đa ${mb} MB` });
    setWorking(kind);
    const fail = (text: string) => { setWorking(null); setProblem({ kind, text }); };
    const sent = await sendTo<Status>('cau-hinh', 'POST', `brand/images/${kind}`, file);
    if (!sent.ok) return fail(sent.problem.fields?.file ?? explain(sent.problem));
    let status = sent.data;
    for (let i = 0; status.state === 'queued' && i < TRIES; i++) {
      await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
      const next = await sendTo<Status>('cau-hinh', 'GET', `brand/images/${status.id}`);
      if (next.ok) status = next.data;
    }
    if (status.state !== 'done') return fail(status.problem ?? 'Máy chủ chưa xử lý xong. Hãy thử lại sau ít phút.');
    await onChange(kind, status.id);
    setWorking(null);
  }

  return (
    <section className="panel" aria-labelledby="anh-nhan-dien">
      <h2 id="anh-nhan-dien">Logo và ảnh</h2>
      <p className="muted">Nhận PNG, JPEG, WebP, SVG. Đổi ảnh chỉ đổi bản nháp; nếu đang sửa tên hay màu thì lưu nháp trước.</p>
      <ul className="records">
        {KINDS.map(({ kind, label, hint, mb }) => (
          <li key={kind}>
            <div>
              <h3>{label}</h3>
              <p>{hint} Tối đa {mb} MB.</p>
              {images[kind]
                ? <img src={`/api/cau-hinh/brand/images/${images[kind]}/content`} alt={`${label} đang chọn`} style={{ maxHeight: kind === 'hero' ? 120 : 64, maxWidth: '100%' }} />
                : <p className="muted">Đang dùng hình mặc định.</p>}
              {working === kind && <p role="status">Đang quét và xử lý ảnh…</p>}
              {problem?.kind === kind && <p className="error" role="alert">{problem.text}</p>}
            </div>
            <div className="row-buttons">
              <label>
                <span>Tải {label.toLowerCase()}</span>
                <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" disabled={disabled || working !== null}
                  onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void upload(kind, file, mb); }} />
              </label>
              {images[kind] && (
                <button type="button" disabled={disabled || working !== null} aria-label={`Bỏ ${label.toLowerCase()}`} onClick={() => void onChange(kind, null)}>Bỏ ảnh</button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
