'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Field } from '../../components/field';
import { when } from '../../lib/cataloging';
import { explain, type Problem, sendTo } from '../../lib/send';
import { type Client, type Scope, WARNINGS } from './types';

const day = (iso: string) => new Intl.DateTimeFormat('vi', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso));
/** yyyy-mm-dd của ô chọn ngày, theo giờ Việt Nam. */
const dateInput = (iso: string | null) => (iso ? new Intl.DateTimeFormat('sv', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso)) : '');
/** Hết hạn vào cuối ngày đã chọn. */
const endOfDay = (value: string) => (value ? new Date(`${value}T23:59:59+07:00`).toISOString() : null);

interface Values { name: string; clientId: string; scopes: string[]; contact: string; expires: string; replacesId: string }
const BLANK: Values = { name: '', clientId: '', scopes: [], contact: '', expires: '', replacesId: '' };

export function Clients({ clients, scopes }: { clients: readonly Client[]; scopes: readonly Scope[] }) {
  const router = useRouter();
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Client | null>(null);
  const [replacing, setReplacing] = useState<Client | null>(null);
  const [deleting, setDeleting] = useState<Client | null>(null);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => { window.removeEventListener('online', sync); window.removeEventListener('offline', sync); };
  }, []);

  const send = async (method: 'POST' | 'PUT' | 'DELETE', path: string, body: object | undefined, version: number | null, done: string): Promise<Problem | null> => {
    setBusy(true);
    setMessage('');
    setProblem('');
    const sent = await sendTo('ket-noi-may', method, path, body, version === null ? {} : { 'if-match': `"${version}"` });
    setBusy(false);
    if (!sent.ok) {
      if (sent.problem.status === 412) setStale(true);
      else if (!sent.problem.fields) setProblem(explain(sent.problem));
      return sent.problem;
    }
    setStale(false);
    setMessage(done);
    router.refresh();
    return null;
  };
  const body = (client: Client, patch: object = {}) => ({
    name: client.name, scopes: client.scopes, contact: client.contact, expiresAt: client.expiresAt, enabled: client.enabled, ...patch,
  });
  const form = editing ?? null;
  return (
    <>
      {!online && <p className="notice" role="status">Máy này đang mất mạng. Bạn xem được danh sách đã tải nhưng chưa lưu thay đổi được.</p>}
      {stale && (
        <div className="alert" role="alert">
          <h2>Người khác vừa sửa</h2>
          <p>Thay đổi của bạn chưa được lưu. Tải lại để xem bản mới rồi làm lại.</p>
          <button type="button" onClick={() => { setStale(false); router.refresh(); }}>Tải lại</button>
        </div>
      )}
      <p role="status" className="good">{message}</p>
      {problem && <p className="bad" role="alert">{problem}</p>}

      {clients.length === 0 ? (
        <section className="panel" aria-labelledby="trong">
          <h2 id="trong">Chưa khai máy nào</h2>
          <p className="empty">
            Để một hệ thống khác gọi API: tạo ứng dụng loại M2M (client credentials) trên WSO2 của trường, cấp scope cần dùng, rồi khai client id đó ở form bên dưới.
            Bí mật (client secret) chỉ đặt ở hệ thống kia.
          </p>
        </section>
      ) : (
        <section className="panel" aria-labelledby="ds">
          <h2 id="ds">Máy đã khai ({clients.length})</h2>
          <div className="scroll" tabIndex={0} role="region" aria-label="Máy đã khai">
            <table>
              <thead>
                <tr><th scope="col">Tên</th><th scope="col">Quyền</th><th scope="col">Người phụ trách</th><th scope="col">Dùng lần cuối</th><th scope="col">Hết hạn</th><th scope="col">Trạng thái</th><th scope="col">Thao tác</th></tr>
              </thead>
              <tbody>
                {clients.map((client) => (
                  <tr key={client.id}>
                    <th scope="row">
                      {client.name}<br /><code>{client.clientId}</code>
                      {client.replacesId && <><br /><span className="muted">Thay cho “{clients.find((c) => c.id === client.replacesId)?.name ?? 'máy đã xoá'}”</span></>}
                    </th>
                    <td>{client.scopes.map((scope) => <span key={scope} className="tag">{scope}</span>)}</td>
                    <td>{client.contact ?? <span className="muted">Chưa ghi</span>}</td>
                    <td>{client.lastUsedAt ? when(client.lastUsedAt) : <span className="muted">Chưa dùng</span>}</td>
                    <td>{client.expiresAt ? day(client.expiresAt) : <span className="muted">Không hết hạn</span>}</td>
                    <td>
                      <span className={client.enabled && !client.warnings.includes('expired') ? 'tag public' : 'tag error'}>
                        {!client.enabled ? 'Đã tắt' : client.warnings.includes('expired') ? 'Hết hạn' : 'Đang bật'}
                      </span>
                      {client.warnings.length > 0 && (
                        <ul className="muted">{client.warnings.map((warning) => <li key={warning}>{WARNINGS[warning]}</li>)}</ul>
                      )}
                    </td>
                    <td>
                      <div className="row-buttons">
                        <button type="button" disabled={busy} onClick={() => { setReplacing(null); setEditing(client); }} aria-label={`Sửa ${client.name}`}>Sửa</button>
                        <button type="button" disabled={busy || !online} aria-label={`${client.enabled ? 'Tắt' : 'Bật'} ${client.name}`}
                          onClick={() => void send('PUT', client.id, body(client, { enabled: !client.enabled }), client.version, client.enabled ? `Đã tắt “${client.name}”.` : `Đã bật “${client.name}”.`)}>
                          {client.enabled ? 'Tắt' : 'Bật'}
                        </button>
                        <button type="button" disabled={busy} onClick={() => { setEditing(null); setReplacing(client); window.scrollTo({ top: document.body.scrollHeight }); }} aria-label={`Thay thế ${client.name} bằng máy mới`}>Thay thế</button>
                        <button type="button" disabled={busy} onClick={() => setDeleting(client)} aria-label={`Xoá ${client.name}`}>Xoá</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel" aria-labelledby="form" aria-busy={busy}>
        <h2 id="form">{form ? `Sửa “${form.name}”` : replacing ? `Khai máy mới thay cho “${replacing.name}”` : 'Khai máy mới'}</h2>
        {replacing && <p className="muted">Máy cũ vẫn chạy tiếp cho đến khi bạn tắt hoặc xoá nó, nên hai bên đổi qua nhau không bị gián đoạn.</p>}
        <ClientForm key={form?.id ?? replacing?.id ?? 'moi'} editing={form} replacing={replacing} clients={clients} scopes={scopes} busy={busy || !online}
          onCancel={() => { setEditing(null); setReplacing(null); }}
          onSave={async (values) => {
            const common = { name: values.name.trim(), scopes: values.scopes, contact: values.contact.trim() || null, expiresAt: endOfDay(values.expires) };
            const result = form
              ? await send('PUT', form.id, { ...common, enabled: form.enabled }, form.version, `Đã lưu “${common.name}”.`)
              : await send('POST', '', { ...common, clientId: values.clientId.trim(), replacesId: values.replacesId || null }, null, `Đã khai “${common.name}”.`);
            if (!result) { setEditing(null); setReplacing(null); }
            return result;
          }} />
      </section>

      {deleting && (
        <DeleteDialog client={deleting} busy={busy} onClose={() => setDeleting(null)}
          onConfirm={async (typed) => {
            const result = await send('DELETE', `${deleting.id}?confirm=${encodeURIComponent(typed)}`, undefined, deleting.version, `Đã xoá “${deleting.name}”.`);
            if (!result) setDeleting(null);
            return result;
          }} />
      )}
    </>
  );
}

function ClientForm({ editing, replacing, clients, scopes, busy, onSave, onCancel }: {
  editing: Client | null; replacing: Client | null; clients: readonly Client[]; scopes: readonly Scope[]; busy: boolean;
  onSave: (values: Values) => Promise<Problem | null>; onCancel: () => void;
}) {
  const [values, setValues] = useState<Values>(editing
    ? { name: editing.name, clientId: editing.clientId, scopes: [...editing.scopes], contact: editing.contact ?? '', expires: dateInput(editing.expiresAt), replacesId: '' }
    : { ...BLANK, replacesId: replacing?.id ?? '', scopes: replacing ? [...replacing.scopes] : [], contact: replacing?.contact ?? '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (patch: Partial<Values>) => setValues({ ...values, ...patch });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const result = await onSave(values);
    if (result?.code === 'duplicate') setErrors({ clientId: 'Client id này đã được khai' });
    else setErrors(result?.fields ?? {});
    if (!result) setValues(BLANK);
  };
  const toggle = (scope: string, on: boolean) => set({ scopes: on ? [...values.scopes, scope] : values.scopes.filter((one) => one !== scope) });
  const count = Object.keys(errors).length;
  return (
    <form onSubmit={submit} noValidate>
      {count > 1 && <p className="error" role="alert">Có {count} mục chưa đúng, xem bên dưới.</p>}
      <div className="grid">
        <Field id="km-ten" label="Tên" error={errors.name} hint="Tên hệ thống gọi API, ví dụ “LMS”.">
          {(aria) => <input {...aria} value={values.name} maxLength={100} autoComplete="off" onChange={(e) => set({ name: e.target.value })} />}
        </Field>
        <Field id="km-client" label="Client id" error={errors.clientId} hint={editing ? 'Không đổi được sau khi khai.' : 'Của ứng dụng M2M trên WSO2.'}>
          {(aria) => <input {...aria} value={values.clientId} disabled={editing !== null} maxLength={200} autoComplete="off" spellCheck={false} onChange={(e) => set({ clientId: e.target.value })} />}
        </Field>
        <Field id="km-lien-he" label="Người phụ trách" error={errors.contact} hint="Email hoặc số điện thoại của người liên hệ khi máy gặp sự cố.">
          {(aria) => <input {...aria} value={values.contact} maxLength={200} autoComplete="off" onChange={(e) => set({ contact: e.target.value })} />}
        </Field>
        <Field id="km-het-han" label="Hết hạn" error={errors.expiresAt} hint="Để trống nếu không giới hạn. Nên đặt hạn để phải rà lại quyền định kỳ.">
          {(aria) => <input {...aria} type="date" value={values.expires} onChange={(e) => set({ expires: e.target.value })} />}
        </Field>
        {!editing && !replacing && clients.length > 0 && (
          <Field id="km-thay" label="Thay cho máy" error={errors.replacesId} hint="Chỉ để ghi lại máy này thay máy nào.">
            {(aria) => (
              <select {...aria} value={values.replacesId} onChange={(e) => set({ replacesId: e.target.value })}>
                <option value="">Không thay máy nào</option>
                {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
              </select>
            )}
          </Field>
        )}
      </div>
      <fieldset aria-describedby={errors.scopes ? 'km-quyen-loi' : undefined}>
        <legend>Quyền được cấp (scope)</legend>
        {scopes.map(({ scope, about }) => (
          <label key={scope} className="check">
            <input type="checkbox" checked={values.scopes.includes(scope)} onChange={(e) => toggle(scope, e.target.checked)} />
            {' '}<span><strong><code>{scope}</code></strong>: {about}</span>
          </label>
        ))}
        {errors.scopes && <p className="error" id="km-quyen-loi">{errors.scopes}</p>}
        <p className="hint">Một quyền chỉ có hiệu lực khi có ở cả đây và trong token WSO2 cấp cho máy. Cấp ít quyền nhất đủ dùng.</p>
      </fieldset>
      <div className="row-buttons">
        <button type="submit" className="main" disabled={busy}>{editing ? 'Lưu thay đổi' : 'Khai máy'}</button>
        {(editing || replacing) && <button type="button" onClick={onCancel}>Thôi</button>}
      </div>
    </form>
  );
}

/** Xoá không hoàn tác: phải gõ lại đúng tên máy. */
function DeleteDialog({ client, busy, onClose, onConfirm }: { client: Client; busy: boolean; onClose: () => void; onConfirm: (typed: string) => Promise<Problem | null> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState('');
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="xoa-may">
      <h2 id="xoa-may">Xoá “{client.name}”?</h2>
      <p>Hệ thống này sẽ không gọi được API nữa và không hoàn tác được. Muốn giữ lại để xem lịch sử thì chọn Tắt thay vì Xoá.</p>
      <form onSubmit={async (event) => {
        event.preventDefault();
        const result = await onConfirm(typed);
        if (result) setError(result.fields?.confirm ?? explain(result));
      }}>
        <Field id="xoa-ten" label={`Gõ lại tên máy: ${client.name}`} error={error}>
          {(aria) => <input {...aria} value={typed} autoComplete="off" onChange={(e) => setTyped(e.target.value)} />}
        </Field>
        <div className="row-buttons">
          <button type="submit" className="main" disabled={busy || typed !== client.name}>Xoá máy</button>
          <button type="button" onClick={() => ref.current?.close()}>Thôi</button>
        </div>
      </form>
    </dialog>
  );
}
