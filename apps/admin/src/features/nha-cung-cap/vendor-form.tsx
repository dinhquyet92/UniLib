'use client';
import { type FormEvent, useState } from 'react';
import { Field, Options } from '../../components/field';
import { ORDER_FORMATS, type Vendor, VENDOR_KINDS } from './types';
import { Result, useAction } from './use-action';

const BLANK = { code: '', name: '', kind: 'publisher', email: '', phone: '', address: '', taxCode: '', claimEmail: '', orderFormat: 'csv' };
type Values = typeof BLANK;
const SHOWN = Object.keys(BLANK);

/** Thêm mới khi không có `vendor`. Ngừng dùng thay cho xoá. */
export function VendorForm({ vendor }: { vendor?: Vendor }) {
  const { busy, problem, errors, done, run } = useAction();
  const [form, setForm] = useState<Values>(() => (vendor
    ? { ...BLANK, ...Object.fromEntries(SHOWN.map((field) => [field, vendor[field as keyof Vendor] ?? ''])) } as Values
    : BLANK));
  const save = async (active: boolean, message: string) => {
    if (await run(vendor ? 'PUT' : 'POST', vendor ? `vendors/${vendor.id}` : 'vendors', { ...form, active }, message) && !vendor) setForm(BLANK);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save(vendor?.active ?? true, vendor ? 'Đã lưu nhà cung cấp.' : 'Đã thêm nhà cung cấp.');
  };
  const input = (field: keyof Values, label: string, hint?: string) => (
    <Field id={`ncc-${field}`} label={label} error={errors[field]} hint={hint}>
      {(aria) => <input {...aria} value={form[field]} autoComplete="off" onChange={(e) => setForm({ ...form, [field]: e.target.value })} />}
    </Field>
  );
  const select = (field: keyof Values, label: string, from: Record<string, string>, hint?: string) => (
    <Field id={`ncc-${field}`} label={label} error={errors[field]} hint={hint}>
      {(aria) => <select {...aria} value={form[field]} onChange={(e) => setForm({ ...form, [field]: e.target.value })}><Options from={from} /></select>}
    </Field>
  );
  return (
    <form onSubmit={submit} noValidate>
      <div className="grid">
        {input('code', 'Mã', 'Chữ không dấu, số, dấu chấm, gạch ngang')}
        {input('name', 'Tên nhà cung cấp')}
        {select('kind', 'Loại', VENDOR_KINDS)}
        {input('taxCode', 'Mã số thuế')}
        {input('email', 'Email')}
        {input('phone', 'Điện thoại')}
        {input('address', 'Địa chỉ')}
        {input('claimEmail', 'Email nhận đòi số tạp chí')}
        {select('orderFormat', 'Định dạng đơn họ nhận', ORDER_FORMATS, 'Hiện chỉ xuất được CSV và trang in')}
      </div>
      <Result problem={problem} done={done} shown={SHOWN} />
      <div className="row-buttons">
        <button type="submit" className="main" disabled={busy}>{vendor ? 'Lưu' : 'Thêm nhà cung cấp'}</button>
        {vendor && (
          <button type="button" disabled={busy} onClick={() => save(!vendor.active, vendor.active ? 'Đã ngừng dùng.' : 'Đã dùng lại.')}>
            {vendor.active ? 'Ngừng dùng' : 'Dùng lại'}
          </button>
        )}
      </div>
    </form>
  );
}
