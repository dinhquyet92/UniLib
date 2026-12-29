'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import {
  type CatalogRecord, type Duplicate, emptyForm, FIELDS, KINDS, LANGUAGES, type RecordForm, ROLES, show, VISIBILITY, when,
} from '../lib/cataloging';
import { NameLink } from '../features/authority/name-link';
import { explain, send } from '../lib/send';
import { Duplicates } from './duplicates';
import { Field, Options } from './field';

type Linked = { readonly id: string; readonly label: string } | null;
interface Person { key: number; name: string; role: string; linked: Linked }

/** Ô nhập giữ nguyên chữ người dùng gõ; chỉ đổi sang kiểu của API khi gửi. */
interface Draft {
  kind: string; title: string; subtitle: string; language: string; publisher: string; year: string;
  abstractVi: string; abstractEn: string; contributors: Person[];
  subjects: string[]; isbn: string; issn: string; doi: string;
}
let nextKey = 0;
const person = (name = '', role = 'author', linked: Linked = null): Person => ({ key: nextKey++, name, role, linked });

const toDraft = (form: RecordForm, authorities: CatalogRecord['authorities'] = {}): Draft => ({
  kind: form.kind, title: form.title, subtitle: form.subtitle ?? '', language: form.language, publisher: form.publisher ?? '',
  year: form.publishedYear?.toString() ?? '', abstractVi: form.abstract.vi ?? '', abstractEn: form.abstract.en ?? '',
  contributors: form.contributors.map(({ name, role, authorityId }) => person(name, role, authorityId ? { id: authorityId, label: authorities[authorityId] ?? name } : null)), subjects: form.subjects,
  isbn: form.isbn.join(', '), issn: form.issn.join(', '), doi: form.doi.join(', '),
});
const split = (text: string) => text.split(/[,;\n]/).map((part) => part.trim()).filter(Boolean);
const toForm = (draft: Draft): RecordForm => ({
  kind: draft.kind, title: draft.title.trim(), subtitle: draft.subtitle.trim() || null, language: draft.language,
  publisher: draft.publisher.trim() || null,
  publishedYear: draft.year.trim() === '' ? null : /^\d{4}$/.test(draft.year.trim()) ? Number(draft.year) : -1, // -1: để API báo sai
  abstract: { vi: draft.abstractVi.trim() || null, en: draft.abstractEn.trim() || null },
  contributors: draft.contributors.filter(({ name }) => name.trim()).map(({ name, role, linked }) => ({ name: name.trim(), role, authorityId: linked?.id ?? null })),
  subjects: draft.subjects, isbn: split(draft.isbn), issn: split(draft.issn), doi: split(draft.doi),
});
/** So như người đọc thấy; riêng người tham gia thì so cả tên chuẩn đang nối, vì hai tên chuẩn khác nhau hiện ra giống nhau. */
const differ = (key: keyof RecordForm, one: unknown, two: unknown) => {
  const links = (value: unknown) => (key === 'contributors' ? (value as RecordForm['contributors']).map(({ authorityId }) => authorityId ?? '').join() : '');
  return show(key, one) !== show(key, two) || links(one) !== links(two);
};
const edited = (key: keyof RecordForm, base: RecordForm, mine: unknown) => differ(key, base[key], mine);
const fingerprint = (draft: Draft) => JSON.stringify(toForm(draft));

/** Biểu mẫu đơn giản, dùng cho cả thêm mới (record = null) và sửa. */
export function RecordEditor({ record: initial, start, marcText }: { record: CatalogRecord | null; start?: RecordForm; marcText?: string }) {
  const router = useRouter();
  const [record, setRecord] = useState(initial);
  const [draft, setDraft] = useState(() => toDraft(initial?.form ?? start ?? emptyForm(), initial?.authorities));
  const [saved, setSaved] = useState(() => (initial ? fingerprint(draft) : ''));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ text: string; good: boolean } | null>(null);
  const [duplicates, setDuplicates] = useState<{ found: Duplicate[]; publish: boolean } | null>(null);
  const [conflict, setConflict] = useState<CatalogRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const summary = useRef<HTMLDivElement>(null);
  const dirty = fingerprint(draft) !== (saved || fingerprint(toDraft(emptyForm())));

  useEffect(() => {
    if (Object.keys(errors).length) summary.current?.focus();
  }, [errors]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const set = (change: Partial<Draft>) => setDraft((old) => ({ ...old, ...change }));
  const adopt = (next: CatalogRecord) => {
    const fresh = toDraft(next.form, next.authorities);
    setRecord(next);
    setDraft(fresh);
    setSaved(fingerprint(fresh));
  };

  async function save({ accept = false, publish = false } = {}) {
    if (busy) return;
    setBusy(true);
    setErrors({});
    setMessage(null);
    setDuplicates(null);
    let current = record;
    if (dirty || !record) {
      const body = { form: toForm(draft), acceptDuplicates: accept, ...(record ? { version: record.version } : { marcText }) };
      const sent = record
        ? await send<CatalogRecord>('PUT', `records/${record.id}`, body)
        : await send<CatalogRecord>('POST', 'records', body);
      if (!sent.ok) {
        setBusy(false);
        const { problem } = sent;
        if (problem.code === 'duplicate') setDuplicates({ found: problem.duplicates as Duplicate[], publish });
        else if (problem.code === 'conflict') setConflict(problem.current as CatalogRecord);
        else if (problem.code === 'invalid') setErrors(problem.fields ?? {});
        else setMessage({ text: explain(problem), good: false });
        return;
      }
      current = sent.data;
      setConflict(null);
      adopt(current);
    }
    let text = 'Đã lưu.';
    let good = true;
    if (publish && current) {
      const moved = await send<CatalogRecord>('PUT', `records/${current.id}/visibility`, { visibility: 'public', version: current.version });
      if (moved.ok) adopt((current = moved.data));
      else if (moved.problem.code === 'conflict') adopt((current = moved.problem.current as CatalogRecord));
      text = moved.ok ? 'Đã công bố. Bạn đọc tìm thấy trên cổng sau vài giây.' : `Đã lưu nhưng chưa công bố được. ${explain(moved.problem)}`;
      good = moved.ok;
    }
    setBusy(false);
    if (!record && current) {
      sessionStorage.setItem('unilib-loi-nhan', text);
      router.replace(`/bien-muc/${current.id}`);
      return;
    }
    setMessage({ text, good });
    router.refresh(); // tải lại phần lịch sử
  }

  useEffect(() => {
    const text = sessionStorage.getItem('unilib-loi-nhan');
    if (!text || !initial) return;
    sessionStorage.removeItem('unilib-loi-nhan');
    setMessage({ text: `${text} ${initial.items.length ? '' : 'Có sách in thì thêm bản in ở bên dưới.'}`, good: !text.includes('chưa') });
  }, [initial]);

  async function withdraw() {
    if (!record || !window.confirm('Gỡ tài liệu này khỏi cổng bạn đọc? Có thể công bố lại bất cứ lúc nào.')) return;
    setBusy(true);
    const sent = await send<CatalogRecord>('PUT', `records/${record.id}/visibility`, { visibility: 'withdrawn', version: record.version });
    setBusy(false);
    if (sent.ok) {
      setRecord(sent.data);
      setMessage({ text: 'Đã gỡ khỏi cổng bạn đọc.', good: true });
      router.refresh();
    } else if (sent.problem.code === 'conflict') setConflict(sent.problem.current as CatalogRecord);
    else setMessage({ text: explain(sent.problem), good: false });
  }

  const labels: Record<string, [string, string]> = { // lỗi của mục nào thì dẫn tới ô nào
    title: ['nhan-de', 'Nhan đề'], subtitle: ['phu-de', 'Phụ đề'], kind: ['loai', 'Loại tài liệu'], language: ['ngon-ngu', 'Ngôn ngữ'],
    publisher: ['nxb', 'Nhà xuất bản'], publishedYear: ['nam', 'Năm'], abstractVi: ['tom-tat', 'Tóm tắt'], abstractEn: ['tom-tat-en', 'Tóm tắt tiếng Anh'],
    contributors: ['them-nguoi', 'Tác giả'], subjects: ['chu-de', 'Chủ đề'], isbn: ['isbn', 'ISBN'], issn: ['issn', 'ISSN'], doi: ['doi', 'DOI'],
  };
  const visibility = record?.visibility;
  return (
    <form onSubmit={(event: FormEvent) => { event.preventDefault(); void save(); }} noValidate>
      {record && (
        <div className="head">
          <h1>{record.form.title}</h1>
          <span className={`tag ${record.visibility}`}>{VISIBILITY[record.visibility]}</span>
        </div>
      )}
      {Object.keys(errors).length > 0 && (
        <div className="alert" role="alert" tabIndex={-1} ref={summary}>
          <h2>Chưa lưu được, cần sửa {Object.keys(errors).length} mục</h2>
          <ul>
            {Object.entries(errors).map(([name, text]) => {
              const [id, label] = labels[name] ?? ['', name];
              return <li key={name}><a href={`#${id}`} onClick={(event) => { event.preventDefault(); document.getElementById(id)?.focus(); }}>{label}</a>: {text}</li>;
            })}
          </ul>
        </div>
      )}
      {duplicates && <Duplicates found={duplicates.found} busy={busy} onAccept={() => void save({ accept: true, publish: duplicates.publish })} />}
      {conflict && (
        <Conflict current={conflict} mine={toForm(draft)} base={record?.form ?? null} busy={busy}
          onTheirs={() => { adopt(conflict); setConflict(null); router.refresh(); }}
          onMine={() => {
            const mine = toForm(draft);
            const kept = Object.fromEntries(Object.entries(mine).filter(([key, value]) => record && edited(key as keyof RecordForm, record.form, value)));
            adopt(conflict);
            setDraft(toDraft({ ...conflict.form, ...kept }, {
              ...conflict.authorities, ...Object.fromEntries(draft.contributors.flatMap(({ linked }) => (linked ? [[linked.id, linked.label]] : []))),
            }));
            setConflict(null);
            setMessage({ text: 'Đã ghép, chưa lưu. Xem lại rồi bấm lưu.', good: true });
          }} />
      )}

      <section className="panel">
        <h2>Thông tin chính</h2>
        <div className="grid">
          <div className="full">
            <Field id="nhan-de" label="Nhan đề (bắt buộc)" error={errors.title}>
              {(aria) => <input {...aria} value={draft.title} onChange={(e) => set({ title: e.target.value })} required autoComplete="off" />}
            </Field>
          </div>
          <div className="full">
            <Field id="phu-de" label="Phụ đề" error={errors.subtitle}>
              {(aria) => <input {...aria} value={draft.subtitle} onChange={(e) => set({ subtitle: e.target.value })} autoComplete="off" />}
            </Field>
          </div>
          <Field id="loai" label="Loại tài liệu" error={errors.kind}>
            {(aria) => <select {...aria} value={draft.kind} onChange={(e) => set({ kind: e.target.value })}><Options from={KINDS} /></select>}
          </Field>
          <Field id="ngon-ngu" label="Ngôn ngữ" error={errors.language}>
            {(aria) => <select {...aria} value={draft.language} onChange={(e) => set({ language: e.target.value })}><Options from={LANGUAGES} current={draft.language} /></select>}
          </Field>
          <Field id="nxb" label={draft.kind === 'thesis' ? 'Nơi bảo vệ' : 'Nhà xuất bản'} error={errors.publisher}>
            {(aria) => <input {...aria} value={draft.publisher} onChange={(e) => set({ publisher: e.target.value })} autoComplete="off" />}
          </Field>
          <Field id="nam" label={draft.kind === 'thesis' ? 'Năm bảo vệ' : 'Năm xuất bản'} error={errors.publishedYear}>
            {(aria) => <input {...aria} value={draft.year} onChange={(e) => set({ year: e.target.value })} inputMode="numeric" maxLength={4} autoComplete="off" />}
          </Field>
        </div>
      </section>

      <section className="panel">
        <h2>Tác giả và người tham gia</h2>
        <People people={draft.contributors} error={errors.contributors} onChange={(contributors) => set({ contributors })} />
      </section>

      <section className="panel">
        <h2>Nội dung</h2>
        <Subjects subjects={draft.subjects} error={errors.subjects} onChange={(subjects) => set({ subjects })} />
        <Field id="tom-tat" label="Tóm tắt" error={errors.abstractVi}>
          {(aria) => <textarea {...aria} rows={6} value={draft.abstractVi} onChange={(e) => set({ abstractVi: e.target.value })} />}
        </Field>
        <Field id="tom-tat-en" label="Tóm tắt tiếng Anh" error={errors.abstractEn}>
          {(aria) => <textarea {...aria} rows={3} lang="en" value={draft.abstractEn} onChange={(e) => set({ abstractEn: e.target.value })} />}
        </Field>
      </section>

      <section className="panel">
        <h2>Số định danh</h2>
        <div className="grid">
          <Field id="isbn" label="ISBN" error={errors.isbn} hint="In cạnh mã vạch ở bìa sau. Nhiều số thì cách nhau bằng dấu phẩy.">
            {(aria) => <input {...aria} value={draft.isbn} onChange={(e) => set({ isbn: e.target.value })} autoComplete="off" onKeyDown={noSubmit} />}
          </Field>
          <Field id="issn" label="ISSN" error={errors.issn} hint="Dành cho báo, tạp chí.">
            {(aria) => <input {...aria} value={draft.issn} onChange={(e) => set({ issn: e.target.value })} autoComplete="off" />}
          </Field>
          <Field id="doi" label="DOI" error={errors.doi} hint="Ví dụ 10.1234/abc">
            {(aria) => <input {...aria} value={draft.doi} onChange={(e) => set({ doi: e.target.value })} autoComplete="off" />}
          </Field>
        </div>
      </section>

      <div className="actions">
        <button className="main" type="submit" disabled={busy}>{!record || visibility === 'staff' ? 'Lưu nháp' : 'Lưu'}</button>
        {visibility !== 'public' && (
          <button type="button" disabled={busy} onClick={() => void save({ publish: true })}>
            {visibility === 'withdrawn' ? 'Công bố lại' : 'Lưu và công bố'}
          </button>
        )}
        {visibility === 'public' && <button type="button" disabled={busy} onClick={() => void withdraw()}>Gỡ khỏi cổng</button>}
        <p role="status" className={message ? (message.good ? 'good' : 'bad') : 'muted'}>
          {busy ? 'Đang lưu…' : message ? message.text
            : dirty && record ? 'Có thay đổi chưa lưu'
            : record ? `Sửa lần cuối ${when(record.updatedAt)}${record.updatedBy ? `, ${record.updatedBy}` : ''}` : ''}
        </p>
      </div>
    </form>
  );
}

/** Đầu đọc mã vạch gõ kèm phím Enter; ở ô ISBN thì chưa phải lúc lưu. */
const noSubmit = (event: { key: string; preventDefault: () => void }) => {
  if (event.key === 'Enter') event.preventDefault();
};

function People({ people, error, onChange }: { people: Draft['contributors']; error?: string; onChange: (next: Draft['contributors']) => void }) {
  const added = useRef<number | null>(null);
  const replace = (at: number, change: object) => onChange(people.map((p, i) => (i === at ? { ...p, ...change } : p)));
  return (
    <div>
      {error && <p className="error" id="nguoi-loi">{error}</p>}
      <ul className="people">
        {people.map(({ key, name, role, linked }, i) => (
          <li key={key}>
            <label>
              <span>Họ tên người {i + 1}</span>
              <input value={name} autoComplete="off" onChange={(e) => replace(i, { name: e.target.value, linked: null })}
                ref={(node) => { if (node && added.current === key) { added.current = null; node.focus(); } }} />
            </label>
            <label>
              <span>Vai trò</span>
              <select value={role} onChange={(e) => replace(i, { role: e.target.value })}><Options from={ROLES} current={role} /></select>
            </label>
            <div className="row-buttons">
              <button type="button" disabled={i === 0} aria-label={`Đưa ${name || `người ${i + 1}`} lên trên`}
                onClick={() => onChange(people.flatMap((p, j) => (j === i - 1 ? [people[i]!, p] : j === i ? [] : [p])))}>Lên</button>
              <button type="button" aria-label={`Bỏ ${name || `người ${i + 1}`}`}
                onClick={() => { onChange(people.filter((_, j) => j !== i)); document.getElementById('them-nguoi')?.focus(); }}>Bỏ</button>
            </div>
            {/* Sửa tên là bỏ nối, vì tên khác có thể là người khác. */}
            <NameLink name={name} linked={linked} onLink={(to) => replace(i, { linked: to })} />
          </li>
        ))}
      </ul>
      <button type="button" id="them-nguoi" aria-describedby={error ? 'nguoi-loi' : undefined}
        onClick={() => { const next = person(); added.current = next.key; onChange([...people, next]); }}>Thêm người</button>
    </div>
  );
}

function Subjects({ subjects, error, onChange }: { subjects: string[]; error?: string; onChange: (next: string[]) => void }) {
  const [text, setText] = useState('');
  const [known, setKnown] = useState<string[]>([]);
  useEffect(() => {
    if (text.trim().length < 2) return;
    let stale = false;
    const timer = setTimeout(async () => {
      const sent = await send<string[]>('GET', `subjects?q=${encodeURIComponent(text.trim().slice(0, 200))}`);
      if (!stale && sent.ok) setKnown(sent.data);
    }, 250);
    return () => { stale = true; clearTimeout(timer); };
  }, [text]);
  const add = () => {
    const label = text.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (label && !subjects.includes(label)) onChange([...subjects, label]);
    setText('');
  };
  return (
    <div>
      <Field id="chu-de" label="Chủ đề" error={error} hint="Gõ rồi nhấn Enter. Nên chọn chủ đề đã có trong danh sách gợi ý để bạn đọc lọc được.">
        {(aria) => (
          <div className="with-button">
            <input {...aria} list="chu-de-co-san" value={text} autoComplete="off" onChange={(e) => setText(e.target.value)} onBlur={add}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }} />
            <datalist id="chu-de-co-san">{known.filter((label) => !subjects.includes(label)).map((label) => <option key={label} value={label} />)}</datalist>
          </div>
        )}
      </Field>
      {subjects.length > 0 && (
        <ul className="chips" aria-label="Chủ đề đã chọn">
          {subjects.map((label) => (
            <li key={label}>{label}<button type="button" aria-label={`Bỏ chủ đề ${label}`}
              onClick={() => { onChange(subjects.filter((other) => other !== label)); document.getElementById('chu-de')?.focus(); }}>×</button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Người khác đã lưu trước. Chỉ ra đúng những mục khác nhau rồi để thủ thư quyết, không tự trộn. */
function Conflict({ current, mine, base, busy, onTheirs, onMine }: {
  current: CatalogRecord; mine: RecordForm; base: RecordForm | null; busy: boolean; onTheirs: () => void; onMine: () => void;
}) {
  const differs = (Object.keys(mine) as (keyof RecordForm)[]).filter((key) => differ(key, mine[key], current.form[key]));
  return (
    <div className="alert" role="alert" tabIndex={-1} ref={(node) => node?.focus()}>
      <h2>{current.updatedBy ?? 'Người khác'} đã sửa biểu ghi này trong lúc bạn làm</h2>
      <p>Chưa lưu gì của bạn. {differs.length ? 'Những mục đang khác nhau:' : 'Nội dung hai bên giống nhau, chỉ trạng thái hoặc bản MARC thay đổi.'}</p>
      {differs.length > 0 && (
        <dl className="compare">
          {differs.map((key) => (
            <div key={key}>
              <dt>{FIELDS[key]}</dt>
              <dd>Trên máy chủ: {show(key, current.form[key])}</dd>
              <dd>{base && !edited(key, base, mine[key]) ? 'Bạn không sửa mục này' : `Của bạn: ${show(key, mine[key])}`}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="row-buttons">
        <button type="button" disabled={busy} onClick={onTheirs}>Lấy bản trên máy chủ, bỏ phần của tôi</button>
        <button type="button" disabled={busy} onClick={onMine}>Giữ các mục tôi đã sửa, còn lại lấy từ máy chủ</button>
      </div>
    </div>
  );
}
