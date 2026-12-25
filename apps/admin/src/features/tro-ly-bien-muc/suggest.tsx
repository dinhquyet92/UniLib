'use client';
import { useState } from 'react';
import { Duplicates } from '../../components/duplicates';
import { Field } from '../../components/field';
import type { CatalogRecord, Duplicate, RecordForm } from '../../lib/cataloging';
import { explain, send, sendTo } from '../../lib/send';
import { REFUSED, type Suggestion } from './types';

type Suggested = Extract<Suggestion, { status: 'suggested' }>;
const same = (label: string) => label.normalize('NFC').toLowerCase();

/** Xin gợi ý, chọn, rồi mới ghi. Không có gì tự vào biểu ghi. */
export function Suggest({ record: initial }: { record: CatalogRecord }) {
  const [record, setRecord] = useState(initial);
  const [result, setResult] = useState<Suggested | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [abstract, setAbstract] = useState('');
  const [useAbstract, setUseAbstract] = useState(false);
  const [duplicates, setDuplicates] = useState<Duplicate[] | null>(null);
  const [notice, setNotice] = useState('');
  const [message, setMessage] = useState<{ text: string; good: boolean } | null>(null);
  const [busy, setBusy] = useState<'asking' | 'saving' | null>(null);

  const have = new Set(record.form.subjects.map(same));
  const chosen = picked.filter((label) => !have.has(same(label)));
  const newAbstract = useAbstract ? abstract.trim() : '';

  async function ask() {
    setBusy('asking');
    setNotice('');
    setMessage(null);
    setDuplicates(null);
    const { title, subtitle, abstract: current } = record.form;
    const sent = await sendTo<Suggestion>('tro-ly-bien-muc', 'POST', 'suggest', {
      instanceId: record.id, title, subtitle, abstractVi: current.vi, abstractEn: current.en,
    });
    setBusy(null);
    setResult(null);
    setPicked([]);
    setUseAbstract(false);
    if (!sent.ok) return setNotice(explain(sent.problem));
    const { data } = sent;
    if (data.status === 'refused') return setNotice(REFUSED[data.reason]);
    if (data.status === 'unknown') return setNotice('Chưa đủ thông tin để gợi ý. Thêm tóm tắt rồi thử lại.');
    setResult(data);
    setAbstract(data.abstract ?? '');
  }

  async function save(acceptDuplicates = false) {
    setBusy('saving');
    setMessage(null);
    setDuplicates(null);
    const form: RecordForm = {
      ...record.form,
      subjects: [...record.form.subjects, ...chosen],
      abstract: { ...record.form.abstract, ...(newAbstract && { vi: newAbstract }) },
    };
    const sent = await send<CatalogRecord>('PUT', `records/${record.id}`, { form, version: record.version, acceptDuplicates });
    setBusy(null);
    if (sent.ok) {
      setRecord(sent.data);
      setPicked([]);
      setUseAbstract(false);
      setMessage({ text: 'Đã ghi vào biểu ghi.', good: true });
      return;
    }
    const { problem } = sent;
    if (problem.code === 'duplicate') setDuplicates(problem.duplicates as Duplicate[]);
    else if (problem.code === 'conflict') {
      setRecord(problem.current as CatalogRecord);
      setMessage({ text: 'Chưa ghi: người khác vừa sửa biểu ghi này. Đã tải bản mới nhất, xem lại rồi bấm ghi lần nữa.', good: false });
    } else setMessage({ text: explain(problem), good: false });
  }

  const choices = (legend: string, labels: string[]) => labels.length > 0 && (
    <fieldset className="choices">
      <legend>{legend}</legend>
      {labels.map((label) => {
        const had = have.has(same(label));
        return (
          <label key={label}>
            <input type="checkbox" checked={had || picked.includes(label)} disabled={had}
              onChange={(e) => setPicked(e.target.checked ? [...picked, label] : picked.filter((other) => other !== label))} />
            <span>{label}{had && ' (đã có)'}</span>
          </label>
        );
      })}
    </fieldset>
  );

  return (
    <>
      <p><button type="button" className={result ? undefined : 'main'} disabled={busy !== null} onClick={() => void ask()}>{result ? 'Xin gợi ý khác' : 'Xin gợi ý'}</button></p>
      <p role="status" className="muted">{busy === 'asking' ? 'Đang xin gợi ý, có thể mất một phút…' : ''}</p>
      {notice && <p className="notice" role="alert">{notice}</p>}
      {result && (
        <section className="panel" aria-labelledby="goi-y">
          <h2 id="goi-y">Gợi ý</h2>
          <p className="notice">Do AI tạo, hãy kiểm tra trước khi ghi.</p>
          <p className="muted">
            {result.basedOn === 'fulltext' ? `Dựa trên toàn văn (${result.pages} trang đầu), nhan đề và tóm tắt.` : 'Chỉ dựa trên nhan đề và tóm tắt, không đọc toàn văn.'}
          </p>
          {choices('Đề mục đã có trong danh mục', result.subjects)}
          {choices('Từ khoá mới', result.keywords)}
          {result.abstract && (
            <>
              <h3>Tóm tắt tiếng Việt đang có</h3>
              <p>{record.form.abstract.vi ?? '(trống)'}</p>
              <Field id="tom-tat-goi-y" label="Tóm tắt gợi ý (sửa được)">
                {(aria) => <textarea {...aria} rows={6} value={abstract} onChange={(e) => setAbstract(e.target.value)} />}
              </Field>
              <div className="checks">
                <label><input type="checkbox" checked={useAbstract} onChange={(e) => setUseAbstract(e.target.checked)} />Dùng tóm tắt này (thay tóm tắt tiếng Việt đang có)</label>
              </div>
            </>
          )}
          {duplicates && <Duplicates found={duplicates} busy={busy !== null} onAccept={() => void save(true)} />}
          <div className="row-buttons">
            <button type="button" className="main" disabled={busy !== null || (!chosen.length && !newAbstract)} onClick={() => void save()}>Ghi vào biểu ghi</button>
          </div>
        </section>
      )}
      <p role="status" className={message?.good ? 'good' : 'bad'}>{message?.text}</p>
    </>
  );
}
