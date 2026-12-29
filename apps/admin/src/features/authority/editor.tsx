'use client';
import { Notice } from '@unilib/ui';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field, Options } from '../../components/field';
import { explain, type Problem, sendTo } from '../../lib/send';
import { type Authority, BRIDGE, KIND_LABELS } from './types';

const lines = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);

/** Thêm mới (authority = null) hoặc sửa một tên chuẩn. */
export function AuthorityEditor({ authority, editable }: { authority: Authority | null; editable: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [saved, setSaved] = useState(false);
  const [kind, setKind] = useState<string>(authority?.kind ?? 'person');
  const [data, setData] = useState({
    label: authority?.label ?? '', variants: authority?.variants.join('\n') ?? '', uri: authority?.uri ?? '', personCode: authority?.personCode ?? '',
    scopeNote: authority?.scopeNote ?? '', note: authority?.note ?? '',
  });
  const errors = problem?.fields ?? {};
  const set = (name: keyof typeof data) => (event: { target: { value: string } }) => { setSaved(false); setData((old) => ({ ...old, [name]: event.target.value })); };

  async function save(acceptDuplicates: boolean) {
    setBusy(true);
    setProblem(null);
    setSaved(false);
    const body = { ...data, variants: lines(data.variants), personCode: kind === 'person' ? data.personCode : null, acceptDuplicates };
    const sent = authority
      ? await sendTo<Authority>(BRIDGE, 'PUT', authority.id, { ...body, updatedAt: authority.updatedAt })
      : await sendTo<Authority>(BRIDGE, 'POST', '', { ...body, kind });
    setBusy(false);
    if (!sent.ok) return setProblem(sent.problem);
    if (!authority) return router.push(`/authority/${sent.data.id}`);
    setSaved(true);
    router.refresh();
  }

  const existing = problem?.code === 'duplicate' ? (problem.existing as { id: string; label: string }[]) : [];
  const holder = problem?.code === 'uri_taken' ? (problem.holder as { id: string; label: string } | null) : null;
  return (
    <form className="ul-form" noValidate onSubmit={(event: FormEvent) => { event.preventDefault(); void save(false); }}>
      {problem && (
        <Notice tone="bad">
          <p>{explain(problem)}</p>
          {[...existing, ...(holder ? [holder] : [])].map(({ id, label }) => <p key={id}><a href={`/authority/${id}`}>Mở “{label}”</a></p>)}
          {existing.length > 0 && kind !== 'subject' && <button type="button" disabled={busy} onClick={() => void save(true)}>Không phải, vẫn lưu</button>}
        </Notice>
      )}
      {saved && <Notice tone="ok">Đã lưu.</Notice>}
      <fieldset disabled={!editable} style={{ margin: 0, padding: 0, border: 0, minWidth: 0 }}>
        {!authority && (
          <Field id="loai" label="Loại" error={errors.kind}>
            {(aria) => <select {...aria} value={kind} onChange={(e) => setKind(e.target.value)}><Options from={KIND_LABELS} /></select>}
          </Field>
        )}
        <Field id="ten-chuan" label="Tên chuẩn (bắt buộc)" error={errors.label}>
          {(aria) => <input {...aria} value={data.label} maxLength={300} required autoComplete="off" onChange={set('label')} />}
        </Field>
        <Field id="ten-khac" label="Tên khác" hint="Mỗi dòng một tên: bút danh, cách viết khác, tên cũ. Bạn đọc tìm bằng tên nào cũng ra." error={errors.variants}>
          {(aria) => <textarea {...aria} rows={4} value={data.variants} onChange={set('variants')} />}
        </Field>
        <Field id="dinh-danh" label="Địa chỉ định danh" hint="ORCID, ROR, VIAF, LCSH… Ghi cả địa chỉ, ví dụ https://orcid.org/0000-0002-1825-0097" error={errors.uri}>
          {(aria) => <input {...aria} type="url" value={data.uri} maxLength={500} autoComplete="off" onChange={set('uri')} />}
        </Field>
        {kind === 'person' && (
          <Field id="ma-nguoi" label="Mã sinh viên, cán bộ" hint="Chỉ điền khi tác giả là người trong trường." error={errors.personCode}>
            {(aria) => <input {...aria} value={data.personCode} maxLength={100} autoComplete="off" onChange={set('personCode')} />}
          </Field>
        )}
        {kind === 'subject' && (
          <Field id="pham-vi" label="Phạm vi dùng" hint="Khi nào dùng đề mục này, khi nào dùng đề mục khác." error={errors.scopeNote}>
            {(aria) => <textarea {...aria} rows={3} value={data.scopeNote} onChange={set('scopeNote')} />}
          </Field>
        )}
        <Field id="ghi-chu" label="Ghi chú nội bộ" error={errors.note}>
          {(aria) => <textarea {...aria} rows={3} value={data.note} onChange={set('note')} />}
        </Field>
      </fieldset>
      {authority && authority.records > 0 && editable && <p className="hint">Đổi tên chuẩn hoặc tên khác sẽ cập nhật {authority.records.toLocaleString('vi-VN')} tài liệu ở trang tìm kiếm. Tên tác giả ghi trên từng tài liệu không đổi.</p>}
      {editable ? (
        <div className="ul-actions ul-form-foot">
          <button type="submit" className="main" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu'}</button>
          {!authority && <a className="button" href="/authority">Huỷ</a>}
        </div>
      ) : <p className="muted">Tên chuẩn dùng chung cho cả trường. Muốn sửa, hãy nhờ người phụ trách biên mục toàn trường.</p>}
    </form>
  );
}
