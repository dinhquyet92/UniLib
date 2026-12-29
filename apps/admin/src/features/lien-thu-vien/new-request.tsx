'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field, Options } from '../../components/field';
import { KINDS, type Library, nameOf, type Partner, PATH, type Role, ROLES } from './types';
import { newKey, useAction, valuesOf } from './use-action';

const SHOWN = ['personCode', 'partnerId', 'libraryId', 'title', 'author', 'isbn', 'issn', 'citation', 'pages', 'neededBy', 'note', 'kind', 'role'];

export function NewRequest({ role: initial, libraries, partners }: { role: Role; libraries: Library[]; partners: Partner[] }) {
  const router = useRouter();
  const { busy, errors, message, run } = useAction();
  const [role, setRole] = useState(initial);
  const [key] = useState(newKey); // bấm hai lần, hay gửi lại khi mất mạng, không tạo hai yêu cầu
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const made = await run<{ id: string }>('POST', 'requests', { ...valuesOf(event.currentTarget), requestKey: key });
    if (made) router.push(`${PATH}/${made.id}`);
  };
  const text = (name: string, label: string, max: number, hint?: string) => (
    <Field id={`ill-${name}`} label={label} hint={hint} error={errors[name]}>{(aria) => <input {...aria} name={name} maxLength={max} autoComplete="off" />}</Field>
  );
  const problem = message(SHOWN);
  return (
    <form onSubmit={submit} noValidate aria-label="Yêu cầu liên thư viện mới">
      <Field id="ill-role" label="Chiều mượn" error={errors.role}>
        {(aria) => <select {...aria} name="role" value={role} onChange={(event) => setRole(event.target.value as Role)}><Options from={ROLES} /></select>}
      </Field>
      <Field id="ill-kind" label="Cần gì" error={errors.kind}>{(aria) => <select {...aria} name="kind"><Options from={KINDS} /></select>}</Field>
      {role === 'borrower' && text('personCode', 'Mã bạn đọc', 64, 'Mã sinh viên hoặc mã cán bộ của người nhờ mượn.')}
      <Field id="ill-partnerId" label={role === 'lender' ? 'Thư viện muốn mượn' : 'Mượn của thư viện'} hint={role === 'borrower' ? 'Chưa biết thì để trống, chọn lúc duyệt.' : undefined} error={errors.partnerId}>
        {(aria) => (
          <select {...aria} name="partnerId" defaultValue="">
            <option value="">Chọn thư viện</option>
            {partners.filter(({ active }) => active).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        )}
      </Field>
      <Field id="ill-libraryId" label="Cơ sở xử lý" error={errors.libraryId}>
        {(aria) => (
          <select {...aria} name="libraryId" defaultValue={libraries.length === 1 ? libraries[0]?.id : ''}>
            <option value="">Chọn cơ sở</option>
            {libraries.map(({ id, name }) => <option key={id} value={id}>{nameOf(name)}</option>)}
          </select>
        )}
      </Field>
      {text('title', 'Nhan đề', 500)}
      {text('author', 'Tác giả', 300)}
      {text('isbn', 'ISBN', 20)}
      {text('issn', 'ISSN', 20)}
      {text('citation', 'Nguồn trích', 1000, 'Tên tạp chí, tập, số, năm.')}
      {text('pages', 'Trang', 100, 'Phần cần sao, ví dụ 12-30.')}
      <Field id="ill-neededBy" label="Cần trước ngày" error={errors.neededBy}>{(aria) => <input {...aria} name="neededBy" type="date" />}</Field>
      <Field id="ill-note" label="Ghi chú" error={errors.note}>{(aria) => <textarea {...aria} name="note" rows={3} maxLength={1000} />}</Field>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <div className="row-buttons">
        <button type="submit" className="main" disabled={busy}>Tạo yêu cầu</button>
        <a className="button" href={PATH}>Thôi</a>
      </div>
    </form>
  );
}
