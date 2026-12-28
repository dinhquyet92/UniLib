'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { when } from '../../lib/cataloging';
import { explain, sendTo } from '../../lib/send';
import type { Stations } from './types';

/** Trạm tự mượn, tủ trả sách được gọi API. Khoá bí mật của trạm nằm ở máy chủ đăng nhập của trường và ở cầu nối SIP2. */
export function StationList({ stations, libraries, commands }: Pick<Stations, 'stations' | 'libraries' | 'commands'>) {
  const router = useRouter();
  const [form, setForm] = useState({ name: '', clientId: '', libraryId: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const libraryName = (id: string | null) => {
    const library = libraries.find((one) => one.id === id);
    return library ? library.name.vi ?? library.code : 'Chưa gắn cơ sở';
  };
  const run = async (method: 'POST' | 'PUT' | 'DELETE', path: string, body: object | undefined, done: string) => {
    setBusy(true);
    setErrors({});
    setProblem('');
    setMessage('');
    const sent = await sendTo('tu-phuc-vu', method, path, body);
    setBusy(false);
    if (!sent.ok) {
      setErrors(sent.problem.fields ?? {});
      setProblem(sent.problem.fields ? '' : explain(sent.problem));
      return false;
    }
    setMessage(done);
    router.refresh();
    return true;
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (await run('POST', '', form, `Đã thêm “${form.name.trim()}”.`)) setForm({ name: '', clientId: '', libraryId: '' });
  };
  return (
    <>
      <p role="status" className="good">{message}</p>
      {problem && <p className="bad" role="alert">{problem}</p>}
      {stations.length === 0 && <p className="empty">Chưa có trạm nào.</p>}
      {stations.map(({ id, clientId, name, libraryId, enabled, lastUsedAt, sipCommands }) => (
        <section key={id} className="panel" aria-labelledby={`${id}-ten`}>
          <div className="online-head">
            <h2 id={`${id}-ten`}>{name}</h2>
            <span className={enabled ? 'tag public' : 'tag'}>{enabled ? 'Đang bật' : 'Đang tắt'}</span>
          </div>
          <p>{libraryName(libraryId)}. Client id: <code>{clientId}</code></p>
          <p className="muted">{lastUsedAt ? `Gọi gần nhất khoảng ${when(lastUsedAt)}.` : 'Chưa gọi lần nào.'}</p>
          <fieldset disabled={busy}>
            <legend>Lệnh SIP2 tuỳ chọn (mặc định tắt)</legend>
            {commands.map(({ code, name: command, about }) => (
              <label key={code} className="check">
                <input type="checkbox" checked={sipCommands.includes(code)} onChange={(event) => {
                  const next = event.target.checked ? [...sipCommands, code] : sipCommands.filter((one) => one !== code);
                  void run('PUT', id, { sipCommands: next }, `Đã ${event.target.checked ? 'bật' : 'tắt'} lệnh ${code} ${command} cho “${name}”.`);
                }} />
                {' '}<strong>{code} {command}</strong>: {about}
              </label>
            ))}
          </fieldset>
          <div className="row-buttons">
            <button type="button" disabled={busy} onClick={() => void run('PUT', id, { name, enabled: !enabled }, enabled ? `Đã tắt “${name}”.` : `Đã bật “${name}”.`)}>{enabled ? 'Tắt' : 'Bật'}</button>
            <button type="button" disabled={busy} onClick={() => {
              if (window.confirm(`Xoá “${name}”? Trạm này sẽ không cho mượn, trả được nữa.`)) void run('DELETE', id, undefined, `Đã xoá “${name}”.`);
            }}>Xoá</button>
          </div>
        </section>
      ))}
      <section className="panel" aria-labelledby="them">
        <h2 id="them">Thêm trạm</h2>
        <form onSubmit={add} noValidate>
          <div className="grid">
            <Field id="tram-ten" label="Tên trạm" error={errors.name}>
              {(aria) => <input {...aria} value={form.name} maxLength={100} autoComplete="off" onChange={(event) => setForm({ ...form, name: event.target.value })} />}
            </Field>
            <Field id="tram-co-so" label="Đặt ở cơ sở" error={errors.libraryId} hint="Trạm chỉ cho mượn sách của cơ sở này">
              {(aria) => (
                <select {...aria} value={form.libraryId} onChange={(event) => setForm({ ...form, libraryId: event.target.value })}>
                  <option value="">Chọn cơ sở</option>
                  {libraries.map(({ id, code, name }) => <option key={id} value={id}>{name.vi ?? code}</option>)}
                </select>
              )}
            </Field>
            <Field id="tram-client" label="Client id" error={errors.clientId} hint="Của ứng dụng loại M2M trên WSO2, đã được cấp scope sip:session">
              {(aria) => <input {...aria} value={form.clientId} maxLength={200} autoComplete="off" spellCheck={false} onChange={(event) => setForm({ ...form, clientId: event.target.value })} />}
            </Field>
          </div>
          <button type="submit" className="main" disabled={busy}>Thêm trạm</button>
        </form>
      </section>
    </>
  );
}
