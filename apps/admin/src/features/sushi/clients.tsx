'use client';
import { EmptyState, Notice, Tag } from '@unilib/ui';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { when } from '../../lib/cataloging';
import { explain, sendTo } from '../../lib/send';
import { Table } from '../thong-ke/table';
import type { SushiClient, SushiSettings } from './types';

const BLANK = { name: '', customerId: '', requestorId: '' };

export function SushiClients({ enabled, url, clients }: SushiSettings) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [values, setValues] = useState(BLANK);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [issued, setIssued] = useState<{ name: string; key: string } | null>(null);

  const send = async <T,>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: object): Promise<T | null> => {
    setBusy(true);
    setMessage('');
    setProblem('');
    setErrors({});
    const sent = await sendTo<T>('sushi', method, path, body);
    setBusy(false);
    if (sent.ok) {
      router.refresh();
      return sent.data;
    }
    if (sent.problem.fields) setErrors(sent.problem.fields);
    else setProblem(explain(sent.problem));
    return null;
  };
  const create = async (event: FormEvent) => {
    event.preventDefault();
    const made = await send<{ key: string }>('POST', '', values);
    if (!made) return;
    setIssued({ name: values.name.trim(), key: made.key });
    setValues(BLANK);
  };
  const toggle = async (client: SushiClient) => {
    if (await send('PUT', client.id, { enabled: !client.enabled })) setMessage(client.enabled ? `Đã tắt khoá của “${client.name}”.` : `Đã bật khoá của “${client.name}”.`);
  };
  const revoke = async (client: SushiClient) => {
    if (!window.confirm(`Thu hồi khoá của “${client.name}”? Bên này không lấy được báo cáo nữa và không hoàn tác được.`)) return;
    if (await send('DELETE', client.id)) setMessage(`Đã thu hồi khoá của “${client.name}”.`);
  };
  const set = (patch: Partial<typeof BLANK>) => setValues({ ...values, ...patch });

  return (
    <>
      {!enabled && <Notice>Tính năng Máy chủ SUSHI đang tắt nên chưa bên nào lấy được báo cáo. Quản trị trường bật ở mục Tính năng rồi mới tạo khoá được.</Notice>}
      <p role="status" className="good">{message}</p>
      {problem && <Notice tone="bad">{problem}</Notice>}

      <section className="panel" aria-labelledby="dia-chi">
        <h2 id="dia-chi">Địa chỉ SUSHI của trường</h2>
        {url ? (
          <>
            <p><code style={{ overflowWrap: 'anywhere' }}>{url}</code></p>
            <Copy text={url} label="Sao chép địa chỉ" />
            <p className="hint">Gửi địa chỉ này cùng customer_id, requestor_id và khoá cho bên thu thập. Có phần mềm tự thêm <code>/r51</code>; khi đó bỏ phần này ở cuối địa chỉ.</p>
          </>
        ) : <p className="empty">Trường chưa có tên miền cho kho tài liệu số. Người vận hành khai tên miền thì địa chỉ sẽ hiện ở đây.</p>}
      </section>

      <section className="panel" aria-labelledby="khoa">
        <h2 id="khoa">Khoá đã cấp</h2>
        {clients.length === 0 ? <EmptyState title="Chưa cấp khoá nào">Mỗi bên thu thập dùng một khoá riêng, để thu hồi một bên không ảnh hưởng bên khác.</EmptyState> : (
          <Table label="Khoá SUSHI đã cấp" head={['Bên thu thập', 'customer_id', 'requestor_id', 'Khoá', 'Dùng lần cuối', 'Trạng thái', 'Thao tác']} rows={clients.map((client) => ({
            key: client.id,
            cells: [
              client.name, <code key="c">{client.customerId}</code>, <code key="r">{client.requestorId}</code>, <code key="k" style={{ whiteSpace: 'nowrap' }}>…{client.keyLast4}</code>,
              client.lastUsedAt ? when(client.lastUsedAt) : 'Chưa dùng', <Tag key="t" tone={client.enabled ? 'ok' : 'neutral'}>{client.enabled ? 'Đang bật' : 'Đã tắt'}</Tag>,
              <div key="b" className="row-buttons">
                <button type="button" disabled={busy} aria-label={`${client.enabled ? 'Tắt' : 'Bật'} ${client.name}`} onClick={() => void toggle(client)}>{client.enabled ? 'Tắt' : 'Bật'}</button>
                <button type="button" disabled={busy} aria-label={`Thu hồi ${client.name}`} onClick={() => void revoke(client)}>Thu hồi</button>
              </div>,
            ],
          }))} />
        )}
      </section>

      {enabled && (
        <section className="panel" aria-labelledby="tao">
          <h2 id="tao">Tạo khoá</h2>
          {issued && (
            <Notice tone="ok">
              <p><strong>Khoá của “{issued.name}”, chỉ hiện một lần này.</strong> Sao chép và gửi cho bên thu thập qua kênh an toàn.</p>
              <p><code data-testid="khoa" style={{ overflowWrap: 'anywhere' }}>{issued.key}</code></p>
              <div className="row-buttons">
                <Copy text={issued.key} label="Sao chép khoá" />
                <button type="button" onClick={() => setIssued(null)}>Tôi đã lưu khoá</button>
              </div>
            </Notice>
          )}
          <form onSubmit={create} noValidate aria-busy={busy}>
            <div className="grid">
              <Field id="su-ten" label="Tên bên thu thập" error={errors.name}>
                {(aria) => <input {...aria} value={values.name} maxLength={100} autoComplete="off" onChange={(e) => set({ name: e.target.value })} />}
              </Field>
              <Field id="su-customer" label="customer_id" error={errors.customerId} hint="Mã của trường mà bên thu thập sẽ dùng. Mỗi khoá một mã.">
                {(aria) => <input {...aria} value={values.customerId} maxLength={64} autoComplete="off" spellCheck={false} onChange={(e) => set({ customerId: e.target.value })} />}
              </Field>
              <Field id="su-requestor" label="requestor_id" error={errors.requestorId} hint="Mã của chính bên thu thập.">
                {(aria) => <input {...aria} value={values.requestorId} maxLength={64} autoComplete="off" spellCheck={false} onChange={(e) => set({ requestorId: e.target.value })} />}
              </Field>
            </div>
            <button type="submit" className="main" disabled={busy}>Tạo khoá</button>
          </form>
        </section>
      )}
    </>
  );
}

/** Trình duyệt không cho ghi vào bộ nhớ tạm (trang không HTTPS) thì nói để người dùng tự bôi đen. */
function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone('Đã sao chép');
    } catch {
      setDone('Trình duyệt không cho sao chép, hãy bôi đen rồi sao chép tay');
    }
  };
  return <span className="row-buttons"><button type="button" onClick={() => void copy()}>{label}</button><span role="status">{done}</span></span>;
}
