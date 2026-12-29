'use client';
import { FormPage, Notice } from '@unilib/ui';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { KINDS, LANGUAGES } from '../../lib/cataloging';
import { explain, type Problem, sendTo } from '../../lib/send';
import styles from './sua-hang-loat.module.css';
import { type Operation, type OpType, type Options, STATUS_FILTERS, TEXT_FIELDS } from './types';

const BASE = '/bien-muc/hang-loat';
const NEEDS_COLLECTION: readonly OpType[] = ['add_collection', 'remove_collection', 'set_collection'];

/** Bước 1 và 2 của lượt sửa: chọn biểu ghi và chọn thao tác. Bấm "Xem trước" tạo lượt rồi sang trang của lượt đó. */
export function Chon({ options }: { options: Options }) {
  const router = useRouter();
  const [mode, setMode] = useState<'filter' | 'list'>('filter');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [list, setList] = useState('');
  const [ops, setOps] = useState<Operation[]>([{ type: 'set_language', value: 'vi' }]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const fields = problem?.fields ?? {};
  const catalogue = options.operations ?? [];
  const collections = options.collections ?? [];
  const kindMoves = options.kindMoves ?? {};
  const max = options.limits?.records ?? 5000;

  const change = (at: number, patch: Partial<Operation>) => setOps(ops.map((op, i) => (i === at ? { ...op, ...patch } : op)));
  const retype = (at: number, type: OpType) => {
    const from = Object.keys(kindMoves)[0];
    const fresh: Operation =
      type === 'set_kind' ? { type, from, to: kindMoves[from ?? '']?.[0] }
        : type === 'replace_text' ? { type, field: 'publisher', find: '', replace: '' }
          : NEEDS_COLLECTION.includes(type) ? { type, collectionId: collections[0]?.id }
            : type === 'set_language' ? { type, value: 'vi' }
              : { type, label: '', value: '' };
    setOps(ops.map((op, i) => (i === at ? fresh : op)));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    const reply = await sendTo<{ id: string }>('sua-hang-loat', 'POST', '', {
      selection: mode === 'filter' ? { q, status: status || null } : { ids: list },
      operations: ops.map(toApi),
    });
    if (reply.ok) router.push(`${BASE}?lan=${reply.data.id}`);
    else {
      setBusy(false);
      setProblem(reply.problem);
    }
  };
  const known = problem?.fields && Object.keys(problem.fields).some((name) => name === 'selection' || name.startsWith('operations'));

  return (
    <form onSubmit={submit} noValidate>
      <FormPage
        title="Sửa metadata hàng loạt"
        crumbs={[{ label: 'Kho tài liệu' }, { label: 'Sửa metadata hàng loạt' }]}
        lead={`Chọn biểu ghi, chọn việc cần làm, xem trước kết quả rồi mới áp dụng. Mỗi lượt tối đa ${max.toLocaleString('vi')} biểu ghi và hoàn tác được trong ${options.limits?.undoDays ?? 30} ngày. Nhan đề, tác giả, số định danh và quyền đọc không sửa được ở đây.`}
        footer={(
          <>
            <button type="submit" className="main" disabled={busy}>{busy ? 'Đang tạo lượt sửa…' : 'Xem trước'}</button>
            <a className="button" href="/bien-muc">Huỷ</a>
          </>
        )}
      >
        <fieldset className={styles.group}>
          <legend>1. Chọn biểu ghi</legend>
          <label className={styles.choice}><input type="radio" name="mode" checked={mode === 'filter'} onChange={() => setMode('filter')} /> Theo bộ lọc, như ô tìm của biên mục</label>
          <label className={styles.choice}><input type="radio" name="mode" checked={mode === 'list'} onChange={() => setMode('list')} /> Dán danh sách mã</label>
          {mode === 'filter' ? (
            <div className="grid">
              <Field id="loc-q" label="Từ khoá" hint="Để trống là chọn mọi biểu ghi theo trạng thái bên cạnh." error={fields.selection}>
                {(aria) => <input {...aria} value={q} onChange={(event) => setQ(event.target.value)} maxLength={200} />}
              </Field>
              <Field id="loc-trang-thai" label="Trạng thái">
                {(aria) => (
                  <select {...aria} value={status} onChange={(event) => setStatus(event.target.value)}>
                    {Object.entries(STATUS_FILTERS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                )}
              </Field>
            </div>
          ) : (
            <Field id="loc-danh-sach" label="Mã biểu ghi, ISBN, DOI hoặc handle" hint="Mỗi mã một dòng, hoặc ngăn cách bằng dấu phẩy. Mã không khớp sẽ được báo lại, không làm hỏng lượt sửa." error={fields.selection}>
              {(aria) => <textarea {...aria} rows={6} value={list} onChange={(event) => setList(event.target.value)} />}
            </Field>
          )}
        </fieldset>

        <fieldset className={styles.group}>
          <legend>2. Chọn việc cần làm</legend>
          <ul className={styles.ops}>
            {ops.map((op, at) => (
              <li key={at}>
                <Field id={`viec-${at}`} label={`Việc ${at + 1}`} error={fields[`operations.${at}`]}>
                  {(aria) => (
                    <select {...aria} value={op.type} onChange={(event) => retype(at, event.target.value as OpType)}>
                      {catalogue.map(({ type, label }) => <option key={type} value={type}>{label}</option>)}
                    </select>
                  )}
                </Field>
                <Params at={at} op={op} change={change} collections={collections} kindMoves={kindMoves} />
                {ops.length > 1 && <button type="button" onClick={() => setOps(ops.filter((_, i) => i !== at))} aria-label={`Bỏ việc ${at + 1}`}>Bỏ</button>}
              </li>
            ))}
          </ul>
          {ops.length < 10 && (
            <button type="button" onClick={() => setOps([...ops, { type: 'set_language', value: 'vi' }])}>Thêm một việc</button>
          )}
          {fields.operations && <p className="error">{fields.operations}</p>}
        </fieldset>
        {problem && !known && <Notice tone="bad">{explain(problem)}</Notice>}
      </FormPage>
    </form>
  );
}

function Params({ at, op, change, collections, kindMoves }: {
  at: number; op: Operation; change: (at: number, patch: Partial<Operation>) => void;
  collections: Options['collections'] & object; kindMoves: Record<string, readonly string[]>;
}) {
  const id = (name: string) => `${name}-${at}`;
  switch (op.type) {
    case 'add_subject':
    case 'remove_subject':
      return (
        <Field id={id('de-muc')} label="Đề mục" hint="Chữ đúng như đang dùng ở biểu ghi.">
          {(aria) => <input {...aria} value={op.label ?? ''} maxLength={300} onChange={(event) => change(at, { label: event.target.value })} />}
        </Field>
      );
    case 'add_collection':
    case 'remove_collection':
    case 'set_collection':
      return (
        <Field id={id('bo-suu-tap')} label="Bộ sưu tập">
          {(aria) => (
            <select {...aria} value={op.collectionId ?? ''} onChange={(event) => change(at, { collectionId: event.target.value })}>
              {collections.length === 0 && <option value="">Chưa có bộ sưu tập</option>}
              {collections.map((collection) => <option key={collection.id} value={collection.id}>{collection.name.vi ?? collection.code} ({collection.code})</option>)}
            </select>
          )}
        </Field>
      );
    case 'set_language':
      return (
        <Field id={id('ngon-ngu')} label="Ngôn ngữ">
          {(aria) => (
            <select {...aria} value={String(op.value ?? 'vi')} onChange={(event) => change(at, { value: event.target.value })}>
              {Object.entries(LANGUAGES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          )}
        </Field>
      );
    case 'set_publisher':
      return (
        <Field id={id('nxb')} label="Nhà xuất bản" hint="Để trống là xoá nhà xuất bản.">
          {(aria) => <input {...aria} value={String(op.value ?? '')} maxLength={300} onChange={(event) => change(at, { value: event.target.value })} />}
        </Field>
      );
    case 'set_year':
      return (
        <Field id={id('nam')} label="Năm xuất bản" hint="Bốn chữ số. Để trống là xoá năm.">
          {(aria) => <input {...aria} inputMode="numeric" value={String(op.value ?? '')} onChange={(event) => change(at, { value: event.target.value })} />}
        </Field>
      );
    case 'replace_text':
      return (
        <>
          <Field id={id('truong')} label="Trường">
            {(aria) => (
              <select {...aria} value={op.field} onChange={(event) => change(at, { field: event.target.value })}>
                {Object.entries(TEXT_FIELDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            )}
          </Field>
          <Field id={id('tim')} label="Chữ cần tìm" hint="Phân biệt chữ hoa, chữ thường.">
            {(aria) => <input {...aria} value={op.find ?? ''} maxLength={200} onChange={(event) => change(at, { find: event.target.value })} />}
          </Field>
          <Field id={id('thay')} label="Thay bằng" hint="Để trống là xoá chữ tìm được.">
            {(aria) => <input {...aria} value={op.replace ?? ''} onChange={(event) => change(at, { replace: event.target.value })} />}
          </Field>
        </>
      );
    case 'set_kind':
      return (
        <>
          <Field id={id('tu-loai')} label="Biểu ghi đang là">
            {(aria) => (
              <select {...aria} value={op.from} onChange={(event) => change(at, { from: event.target.value, to: kindMoves[event.target.value]?.[0] })}>
                {Object.keys(kindMoves).map((kind) => <option key={kind} value={kind}>{KINDS[kind] ?? kind}</option>)}
              </select>
            )}
          </Field>
          <Field id={id('sang-loai')} label="Đổi thành" hint="Chỉ các loại mà MARC không phân biệt.">
            {(aria) => (
              <select {...aria} value={op.to} onChange={(event) => change(at, { to: event.target.value })}>
                {(kindMoves[op.from ?? ''] ?? []).map((kind) => <option key={kind} value={kind}>{KINDS[kind] ?? kind}</option>)}
              </select>
            )}
          </Field>
        </>
      );
  }
}

/** Thao tác trên biểu mẫu thành thân yêu cầu của API. Năm đi dạng số, rỗng là xoá. */
function toApi(op: Operation): object {
  if (op.type === 'set_year') {
    const text = String(op.value ?? '').trim();
    return { type: op.type, value: text === '' ? null : Number(text) };
  }
  if (op.type === 'set_publisher') return { type: op.type, value: String(op.value ?? '').trim() || null };
  return op;
}
