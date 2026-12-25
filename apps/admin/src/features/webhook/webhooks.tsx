'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { explain, sendTo } from '../../lib/send';
import type { Endpoint, WebhooksView } from './types';
import styles from './webhook.module.css';

const day = (iso: string) => new Intl.DateTimeFormat('vi', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso));
const BLANK = { name: '', url: '', types: [] as readonly string[], enabled: true };
type Values = typeof BLANK;

/** Khai nơi nhận, xem gửi được không, xoay khoá, gửi lại. */
export function Webhooks({ view: { ready, events, endpoints } }: { view: WebhooksView }) {
  const router = useRouter();
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const [made, setMade] = useState(0); // đổi thì biểu mẫu thêm mới trống lại
  return (
    <>
      {!ready && <p className="notice">Người vận hành chưa đặt khoá ký webhook cho trường, nên chưa thêm được nơi nhận.</p>}
      {secret && (
        <section className={styles.secret} aria-labelledby="khoa" role="status">
          <h2 id="khoa">Khoá ký của “{secret.name}”</h2>
          <code>{secret.value}</code>
          <p>Chép ngay và đặt vào hệ thống nhận. Rời trang này thì không xem lại được, chỉ đổi được khoá mới.</p>
          <button type="button" onClick={() => setSecret(null)}>Đã chép xong</button>
        </section>
      )}
      {endpoints.map((endpoint) => (
        <EndpointPanel key={endpoint.id} endpoint={endpoint} events={events} onSecret={(value) => setSecret({ name: endpoint.name, value })} />
      ))}
      {endpoints.length === 0 && <p className="empty">Chưa có nơi nhận nào.</p>}
      {ready && (
        <section className="panel" aria-labelledby="them">
          <h2 id="them">Thêm nơi nhận</h2>
          <EndpointForm key={made} id="moi" initial={BLANK} events={events} label="Thêm nơi nhận" save={async (values) => {
            const sent = await sendTo<{ secret: string }>('webhook', 'POST', '', values);
            if (!sent.ok) return sent.problem;
            setSecret({ name: values.name.trim(), value: sent.data.secret });
            setMade(made + 1);
            router.refresh();
            window.scrollTo({ top: 0 });
            return null;
          }} />
        </section>
      )}
    </>
  );
}

function EndpointPanel({ endpoint, events, onSecret }: { endpoint: Endpoint; events: WebhooksView['events']; onSecret: (secret: string) => void }) {
  const router = useRouter();
  const { id, name, url, types, enabled, oldKeyUntil, waiting, sent, failed, errors } = endpoint;
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async <T,>(method: 'POST' | 'DELETE', path: string, done: (data: T) => string) => {
    setBusy(true);
    setMessage('');
    setProblem('');
    const reply = await sendTo<T>('webhook', method, `${id}${path}`);
    setBusy(false);
    if (!reply.ok) return setProblem(explain(reply.problem));
    setMessage(done(reply.data));
    router.refresh();
  };
  return (
    <section className={`panel ${styles.endpoint}`} aria-labelledby={`${id}-ten`}>
      <div className="online-head">
        <h2 id={`${id}-ten`}>{name}</h2>
        <span className={enabled ? 'tag public' : 'tag'}>{enabled ? 'Đang bật' : 'Đang tắt'}</span>
      </div>
      <p className={styles.where}>{url}</p>
      <p className="muted">
        {`Đã gửi ${sent} sự kiện trong 7 ngày, đang chờ ${waiting}, đã bỏ ${failed}.`}
        {oldKeyUntil && ` Khoá cũ còn dùng được tới ${day(oldKeyUntil)}.`}
      </p>
      {errors.length > 0 && <ul>{errors.map((error) => <li key={`${error.label} ${error.message}`}>{error.label}: {error.message} ({error.count} sự kiện)</li>)}</ul>}
      {problem && <p className="bad" role="alert">{problem}</p>}
      <p role="status" className="good">{message}</p>
      <div className={`row-buttons ${styles.buttons}`}>
        <button type="button" disabled={busy || !enabled} onClick={() => run('POST', '/ping', () => 'Đã xếp hàng một sự kiện thử. Vài giây nữa bấm “Xem lại kết quả”.')}>Gửi thử</button>
        <button type="button" disabled={busy} onClick={() => router.refresh()}>Xem lại kết quả</button>
        {failed > 0 && <button type="button" disabled={busy} onClick={() => run<{ count: number }>('POST', '/replay', ({ count }) => `Đang gửi lại ${count} sự kiện.`)}>Gửi lại {failed} sự kiện đã bỏ</button>}
        <button type="button" disabled={busy} onClick={() => {
          if (!window.confirm(`Đổi khoá ký của “${name}”? Khoá cũ còn dùng được 7 ngày.`)) return;
          void run<{ secret: string }>('POST', '/key', ({ secret }) => {
            onSecret(secret);
            window.scrollTo({ top: 0 });
            return 'Đã đổi khoá.';
          });
        }}>Đổi khoá</button>
        <button type="button" disabled={busy} onClick={() => {
          if (window.confirm(`Xoá nơi nhận “${name}”? Các sự kiện đang chờ gửi tới đây cũng bị bỏ.`)) void run('DELETE', '', () => '');
        }}>Xoá</button>
      </div>
      <details>
        <summary>Sửa</summary>
        <EndpointForm id={id} initial={{ name, url, types, enabled }} events={events} label="Lưu" toggle save={async (values) => {
          const reply = await sendTo('webhook', 'PUT', id, values);
          if (!reply.ok) return reply.problem;
          setMessage('Đã lưu.');
          router.refresh();
          return null;
        }} />
      </details>
    </section>
  );
}

function EndpointForm({ id, initial, events, label, toggle = false, save }: {
  id: string;
  initial: Values;
  events: WebhooksView['events'];
  label: string;
  toggle?: boolean;
  save: (values: Values) => Promise<Parameters<typeof explain>[0] | null>;
}) {
  const [form, setForm] = useState<Values>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const failed = await save(form);
    setBusy(false);
    setErrors(failed?.fields ?? {});
    setProblem(failed && !failed.fields ? explain(failed) : '');
  };
  return (
    <form onSubmit={submit} noValidate>
      <div className="grid">
        <Field id={`${id}-name`} label="Tên hệ thống" error={errors.name}>
          {(aria) => <input {...aria} value={form.name} maxLength={100} onChange={(event) => setForm({ ...form, name: event.target.value })} autoComplete="off" />}
        </Field>
        <Field id={`${id}-url`} label="Địa chỉ nhận" error={errors.url} hint="Bắt đầu bằng https://">
          {(aria) => <input {...aria} type="url" value={form.url} maxLength={500} onChange={(event) => setForm({ ...form, url: event.target.value })} autoComplete="off" spellCheck={false} />}
        </Field>
      </div>
      <fieldset className={styles.types} aria-describedby={errors.types ? `${id}-types-loi` : undefined}>
        <legend>Báo khi</legend>
        <div>
          {events.map(({ type, label }) => (
            <label key={type} className={styles.check}>
              <input type="checkbox" checked={form.types.includes(type)}
                onChange={(event) => setForm({ ...form, types: event.target.checked ? [...form.types, type] : form.types.filter((one) => one !== type) })} />
              {label}
            </label>
          ))}
        </div>
        {errors.types && <p className="error" id={`${id}-types-loi`}>{errors.types}</p>}
      </fieldset>
      {toggle && (
        <label className={styles.check}>
          <input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} /> Đang dùng nơi nhận này
        </label>
      )}
      {problem && <p className="bad" role="alert">{problem}</p>}
      <button type="submit" className="main" disabled={busy}>{label}</button>
    </form>
  );
}
