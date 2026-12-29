'use client';
import { type FormEvent, useState } from 'react';
import { EmptyState, Tag } from '@unilib/ui';
import { Field } from '../../components/field';
import type { Partner } from './types';
import { useAction, valuesOf } from './use-action';

function PartnerForm({ partner, done }: { partner?: Partner; done: () => void }) {
  const { busy, errors, message, run } = useAction();
  const id = partner?.id ?? 'moi';
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { active, ...body } = valuesOf(event.currentTarget);
    if (await run(partner ? 'PUT' : 'POST', partner ? `partners/${partner.id}` : 'partners', { ...body, ...(partner && { active: active === 'on' }) })) done();
  };
  const problem = message(['name', 'email', 'address', 'note']);
  return (
    <form onSubmit={submit} noValidate className="ill-act" aria-label={partner ? `Sửa ${partner.name}` : 'Thêm đối tác'}>
      <Field id={`dt-ten-${id}`} label="Tên thư viện" error={errors.name}>{(aria) => <input {...aria} name="name" maxLength={200} defaultValue={partner?.name} autoComplete="off" />}</Field>
      <Field id={`dt-email-${id}`} label="Email" error={errors.email}>{(aria) => <input {...aria} name="email" type="email" maxLength={254} defaultValue={partner?.email ?? ''} autoComplete="off" />}</Field>
      <Field id={`dt-dia-chi-${id}`} label="Địa chỉ" error={errors.address}>{(aria) => <textarea {...aria} name="address" rows={2} maxLength={500} defaultValue={partner?.address ?? ''} />}</Field>
      <Field id={`dt-ghi-chu-${id}`} label="Ghi chú" error={errors.note}>{(aria) => <textarea {...aria} name="note" rows={2} maxLength={1000} defaultValue={partner?.note ?? ''} />}</Field>
      {partner && <div className="checks"><label><input type="checkbox" name="active" defaultChecked={partner.active} /> Đang trao đổi, chọn được cho yêu cầu mới</label></div>}
      {problem && <p className="bad" role="alert">{problem}</p>}
      <div className="row-buttons">
        <button type="submit" className="main" disabled={busy}>{partner ? 'Lưu đối tác' : 'Thêm đối tác'}</button>
        <button type="button" disabled={busy} onClick={done}>Thôi</button>
      </div>
    </form>
  );
}

export function Partners({ partners }: { partners: Partner[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const close = () => setOpen(null);
  return (
    <>
      {open === 'moi' ? <PartnerForm done={close} /> : <button type="button" className="main" onClick={() => setOpen('moi')}>Thêm đối tác</button>}
      {partners.length === 0 ? <EmptyState title="Chưa có đối tác">Thêm thư viện đầu tiên mà trường hay trao đổi sách.</EmptyState> : (
        <ul className="records ill-partners">
          {partners.map((partner) => (
            <li key={partner.id}>
              <div>
                <h2>{partner.name}</h2>
                {partner.email && <p>{partner.email}</p>}
                {partner.address && <p className="ill-text">{partner.address}</p>}
                {partner.note && <p className="ill-text">{partner.note}</p>}
              </div>
              {!partner.active && <Tag>Ngừng trao đổi</Tag>}
              <button type="button" aria-expanded={open === partner.id} onClick={() => setOpen(open === partner.id ? null : partner.id)} aria-label={`Sửa ${partner.name}`}>Sửa</button>
              {open === partner.id && <PartnerForm partner={partner} done={close} />}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
