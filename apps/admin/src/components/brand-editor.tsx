'use client';
import { useRouter } from 'next/navigation';
import { type CSSProperties, type FormEvent, useState } from 'react';
import { when } from '../lib/cataloging';
import { configure, explain, type Problem } from '../lib/send';
import { type BrandFields, type BrandView, contrast, RADIUS } from '../lib/settings';
import { BrandImages } from './brand-images';
import { Field } from './field';

type Draft = {
  schoolVi: string; schoolEn: string; libraryVi: string; libraryEn: string; primaryColor: string; accentColor: string;
  headingFont: 'serif' | 'sans'; corner: 'square' | 'soft' | 'round'; address: string; phone: string; email: string; website: string;
};
const FONTS = { serif: 'Có chân, trang trọng', sans: 'Không chân, hiện đại' };
const CORNERS = { square: 'Vuông', soft: 'Bo nhẹ', round: 'Tròn' };
const STATUS: Record<string, string> = { published: 'Đang dùng', archived: 'Bản cũ' };

const draftOf = (b: BrandFields): Draft => ({
  schoolVi: b.schoolName.vi, schoolEn: b.schoolName.en ?? '', libraryVi: b.libraryName.vi, libraryEn: b.libraryName.en ?? '',
  primaryColor: b.primaryColor, accentColor: b.accentColor, headingFont: b.headingFont, corner: b.corner,
  address: b.contact.address ?? '', phone: b.contact.phone ?? '', email: b.contact.email ?? '', website: b.contact.website ?? '',
});
const bodyOf = (d: Draft) => ({
  schoolName: { vi: d.schoolVi, en: d.schoolEn }, libraryName: { vi: d.libraryVi, en: d.libraryEn },
  primaryColor: d.primaryColor, accentColor: d.accentColor, headingFont: d.headingFont, corner: d.corner,
  contact: { address: d.address, phone: d.phone, email: d.email, website: d.website },
});
const hex = (value: string) => /^#[0-9a-f]{6}$/i.test(value.trim());
const ratio = (value: number) => `${value.toFixed(1).replace('.', ',')} : 1`;

/** Màn hình Cấu hình > Nhận diện (docs/17, mục 17.5): biểu mẫu bên trái, xem thử bên phải, lịch sử bên dưới. */
export function BrandEditor({ initial }: { initial: BrandView }) {
  const router = useRouter();
  const [view, setView] = useState(initial);
  const start = view.draft ?? view.published;
  const [draft, setDraft] = useState<Draft | null>(view.draft ? draftOf(view.draft) : null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = draft ?? (start ? draftOf(start) : null);
  if (!shown) return <p className="alert">Trường chưa có nhận diện nào. Người vận hành cần chạy lệnh tạo trường trước.</p>;
  const change = (part: Partial<Draft>) => {
    setDraft({ ...(draft ?? shown), ...part });
    setMessage('');
  };
  const { onPrimary, onAccent, minContrast } = view.rules;
  const checks = [
    { field: 'primaryColor', label: 'Chữ trắng trên màu chính', value: hex(shown.primaryColor) ? contrast(shown.primaryColor, onPrimary) : 0 },
    { field: 'accentColor', label: 'Chữ đậm trên màu nhấn', value: hex(shown.accentColor) ? contrast(shown.accentColor, onAccent) : 0 },
  ];
  const readable = checks.every(({ value }) => value >= minContrast);

  async function act(run: () => ReturnType<typeof configure<BrandView>>, done: string) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const sent = await run();
    setBusy(false);
    if (!sent.ok) {
      setProblem(sent.problem);
      return;
    }
    setView(sent.data);
    setDraft(sent.data.draft ? draftOf(sent.data.draft) : null);
    setMessage(done);
    router.refresh();
  }
  const save = (event: FormEvent) => {
    event.preventDefault();
    void act(() => configure<BrandView>('PUT', 'brand/draft', { basedOn: view.draft?.token ?? null, ...bodyOf(shown) }), 'Đã lưu bản nháp. Bạn đọc chưa thấy thay đổi cho tới khi công bố.');
  };
  const errors = problem?.fields ?? {};
  const dirty = draft !== null && (!view.draft || JSON.stringify(bodyOf(draft)) !== JSON.stringify(bodyOf(draftOf(view.draft))));
  const preview = {
    '--p-primary': hex(shown.primaryColor) ? shown.primaryColor : '#6b1426',
    '--p-accent': hex(shown.accentColor) ? shown.accentColor : '#e8c987',
    '--p-heading': shown.headingFont === 'serif' ? "'Source Serif 4 Variable', serif" : "'Source Sans 3 Variable', sans-serif",
    '--p-radius': RADIUS[shown.corner],
  } as CSSProperties;

  return (
    <>
      <p className="notice" role="status">
        {view.draft ? `Đang có bản nháp số ${view.draft.version}, chưa công bố.` : `Đang dùng bản số ${view.published?.version}. Sửa bên dưới để tạo bản nháp mới.`}
      </p>
      <div className="brand-layout">
        <form onSubmit={save} aria-label="Nhận diện" noValidate>
          <fieldset className="group">
            <legend>Tên</legend>
            <Field id="ten-truong" label="Tên trường (tiếng Việt)" error={errors.schoolNameVi}>
              {(aria) => <input {...aria} value={shown.schoolVi} maxLength={200} onChange={(e) => change({ schoolVi: e.target.value })} />}
            </Field>
            <Field id="ten-truong-en" label="Tên trường (tiếng Anh)" error={errors.schoolNameEn}>
              {(aria) => <input {...aria} lang="en" value={shown.schoolEn} maxLength={200} onChange={(e) => change({ schoolEn: e.target.value })} />}
            </Field>
            <Field id="ten-thu-vien" label="Tên thư viện (tiếng Việt)" error={errors.libraryNameVi}>
              {(aria) => <input {...aria} value={shown.libraryVi} maxLength={200} onChange={(e) => change({ libraryVi: e.target.value })} />}
            </Field>
            <Field id="ten-thu-vien-en" label="Tên thư viện (tiếng Anh)" error={errors.libraryNameEn}>
              {(aria) => <input {...aria} lang="en" value={shown.libraryEn} maxLength={200} onChange={(e) => change({ libraryEn: e.target.value })} />}
            </Field>
          </fieldset>
          <fieldset className="group">
            <legend>Màu và kiểu chữ</legend>
            {checks.map(({ field, label, value }) => {
              const key = field as 'primaryColor' | 'accentColor';
              const name = key === 'primaryColor' ? 'Màu chính' : 'Màu nhấn';
              return (
                <Field key={field} id={field} label={name} error={errors[field]}
                  hint={hex(shown[key]) ? `${label}: ${ratio(value)}, ${value >= minContrast ? 'đạt' : `cần từ ${ratio(minContrast)} để công bố`}` : 'Ghi dạng #rrggbb'}>
                  {(aria) => (
                    <div className="color">
                      <input type="color" aria-label={`Chọn ${name.toLowerCase()}`} value={hex(shown[key]) ? shown[key].toLowerCase() : '#000000'} onChange={(e) => change({ [key]: e.target.value })} />
                      <input {...aria} value={shown[key]} maxLength={7} spellCheck={false} autoComplete="off" onChange={(e) => change({ [key]: e.target.value })} />
                    </div>
                  )}
                </Field>
              );
            })}
            <fieldset className="choices">
              <legend>Kiểu chữ tiêu đề</legend>
              {Object.entries(FONTS).map(([value, label]) => (
                <label key={value}>
                  <input type="radio" name="kieu-chu" checked={shown.headingFont === value} onChange={() => change({ headingFont: value as Draft['headingFont'] })} />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
            <fieldset className="choices">
              <legend>Góc nút và khung</legend>
              {Object.entries(CORNERS).map(([value, label]) => (
                <label key={value}>
                  <input type="radio" name="goc" checked={shown.corner === value} onChange={() => change({ corner: value as Draft['corner'] })} />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
          </fieldset>
          <fieldset className="group">
            <legend>Liên hệ ở chân trang</legend>
            <Field id="dia-chi" label="Địa chỉ" error={errors.address}>
              {(aria) => <input {...aria} value={shown.address} maxLength={300} autoComplete="off" onChange={(e) => change({ address: e.target.value })} />}
            </Field>
            <Field id="dien-thoai" label="Điện thoại" error={errors.phone}>
              {(aria) => <input {...aria} type="tel" value={shown.phone} maxLength={50} autoComplete="off" onChange={(e) => change({ phone: e.target.value })} />}
            </Field>
            <Field id="email" label="Email" error={errors.email}>
              {(aria) => <input {...aria} type="email" value={shown.email} maxLength={200} autoComplete="off" onChange={(e) => change({ email: e.target.value })} />}
            </Field>
            <Field id="trang-web" label="Trang web" error={errors.website} hint="Bắt đầu bằng https://">
              {(aria) => <input {...aria} type="url" value={shown.website} maxLength={200} autoComplete="off" onChange={(e) => change({ website: e.target.value })} />}
            </Field>
          </fieldset>
          <div className="actions">
            {problem && <p className="error" role="alert">{problem.code === 'conflict' ? problem.message : explain(problem)}</p>}
            {message && <p className="good" role="status">{message}</p>}
            {problem?.code === 'conflict' ? (
              <button type="button" className="main" onClick={() => window.location.reload()}>Tải lại bản mới nhất</button>
            ) : (
              <button type="submit" className={dirty ? 'main' : undefined} disabled={busy || !dirty}>Lưu bản nháp</button>
            )}
            {view.draft && (
              <>
                <button type="button" className={dirty ? undefined : 'main'} disabled={busy || dirty || !readable}
                  title={dirty ? 'Lưu bản nháp trước' : !readable ? 'Màu chưa đủ tương phản' : undefined}
                  onClick={() => void act(() => configure<BrandView>('POST', 'brand/publish', { version: view.draft!.version }), 'Đã công bố. Bạn đọc thấy nhận diện mới ở lần mở trang kế tiếp.')}>
                  Công bố
                </button>
                <button type="button" disabled={busy}
                  onClick={() => { if (window.confirm('Bỏ bản nháp này? Bản đang dùng không đổi.')) void act(() => configure<BrandView>('DELETE', 'brand/draft'), 'Đã bỏ bản nháp.'); }}>
                  Bỏ nháp
                </button>
              </>
            )}
            {!view.draft && draft && <button type="button" disabled={busy} onClick={() => { setDraft(null); setMessage(''); }}>Thôi sửa</button>}
          </div>
        </form>
        <aside className="brand-preview" aria-label="Xem thử" style={preview}>
          <h2>Xem thử</h2>
          <div className="p-top">
            <svg width="30" height="34" viewBox="0 0 44 50" aria-hidden="true">
              <path d="M2 2 H42 V28 Q42 42 22 48 Q2 42 2 28 Z" fill="var(--p-accent)" />
              <path d="M9 16 Q16 12 22 17 Q28 12 35 16 V31 Q28 27 22 32 Q16 27 9 31 Z" fill="var(--p-primary)" />
            </svg>
            <div>
              <strong>{shown.libraryVi || 'Tên thư viện'}</strong>
              <span>{shown.schoolVi || 'Tên trường'}</span>
            </div>
          </div>
          <div className="p-band">
            <p className="p-title">Tìm sách, giáo trình, luận văn</p>
            <div className="p-search"><span>Nhan đề, tác giả, ISBN</span><b>Tìm</b></div>
          </div>
          <div className="p-card">
            <small>Giáo trình, 2024</small>
            <p className="p-title">Giáo trình Cơ sở dữ liệu</p>
            <span className="p-link">Nguyễn Văn An</span>
            <span className="p-button">Đọc online</span>
          </div>
          <div className="p-foot">{[shown.address, shown.phone, shown.email].filter(Boolean).join(' · ') || 'Liên hệ ở chân trang'}</div>
        </aside>
      </div>
      <BrandImages
        images={(view.draft ?? view.published)?.images ?? { logo: null, favicon: null, hero: null }}
        disabled={busy || dirty}
        onChange={(kind, imageId) => act(() => configure<BrandView>('PUT', 'brand/draft/images', { kind, imageId }), 'Đã đổi ảnh ở bản nháp. Bạn đọc thấy sau khi công bố.')}
      />
      <section className="panel" aria-labelledby="lich-su-nhan-dien">
        <h2 id="lich-su-nhan-dien">Các bản đã công bố</h2>
        <ul className="records">
          {view.history.map((item) => (
            <li key={item.version}>
              <div>
                <h3>Bản {item.version} <span className={item.status === 'published' ? 'tag public' : 'tag'}>{STATUS[item.status]}</span></h3>
                <p>
                  <span className="swatch" style={{ background: item.primaryColor }} aria-hidden="true" />
                  <span className="swatch" style={{ background: item.accentColor }} aria-hidden="true" />
                  {item.schoolName}{item.publishedAt && `, công bố ${when(item.publishedAt)}`}{item.createdBy && `, ${item.createdBy} soạn`}
                </p>
              </div>
              {item.status !== 'published' && (
                <button type="button" disabled={busy} aria-label={`Dùng lại bản ${item.version}`}
                  onClick={() => { if (window.confirm(`Dùng lại bản ${item.version} ngay bây giờ?`)) void act(() => configure<BrandView>('POST', 'brand/restore', { version: item.version }), `Đã dùng lại bản ${item.version}.`); }}>
                  Dùng lại bản này
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
