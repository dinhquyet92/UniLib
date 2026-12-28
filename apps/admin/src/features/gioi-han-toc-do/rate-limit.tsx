'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Field } from '../../components/field';
import { explain, type Problem, sendTo } from '../../lib/send';
import { type Kind, KINDS, type Limits, MODES, type Mode, type RateLimitView, type Rule } from './types';

const number = (n: number) => new Intl.NumberFormat('vi').format(n);
const blank = { kind: 'campus' as Kind, network: '', clientId: '', perSecond: '', burst: '', note: '' };
type Form = typeof blank;

/** Chế độ, hạn mức mặc định và các ngoại lệ. Mọi thay đổi gửi kèm `version` (If-Match): người khác vừa sửa thì báo, không ghi đè lặng lẽ. */
export function RateLimit({ view }: { view: RateLimitView }) {
  const router = useRouter();
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Rule | null>(null);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => { window.removeEventListener('online', sync); window.removeEventListener('offline', sync); };
  }, []);

  /** Gửi một thay đổi; trả về lỗi của biểu mẫu nếu có để biểu mẫu hiện cạnh ô. */
  const change = async (method: 'PUT' | 'POST' | 'DELETE', path: string, body: object | undefined, done: string): Promise<Problem | null> => {
    setBusy(true);
    setMessage('');
    setProblem('');
    const sent = await sendTo('gioi-han-toc-do', method, path, body, { 'if-match': `"${view.version}"` });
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
  const exceeded = Object.entries(view.exceeded24h).filter(([, n]) => n > 0);
  return (
    <>
      {!online && <p className="notice" role="status">Máy này đang mất mạng. Bạn vẫn xem được cấu hình đã tải, nhưng chưa lưu thay đổi được.</p>}
      {view.counter === 'local' && (
        <p className="notice" role="status">
          Đang đếm riêng từng máy chủ API: bộ đếm dùng chung (Valkey) chưa nối hoặc đang hỏng. Hạn mức vẫn áp dụng nhưng mỗi máy chủ đếm một mình,
          nên tổng số lượt có thể cao hơn hạn mức.
        </p>
      )}
      {stale && (
        <div className="alert" role="alert">
          <h2>Người khác vừa sửa cấu hình</h2>
          <p>Thay đổi của bạn chưa được lưu. Tải lại để xem cấu hình mới rồi làm lại.</p>
          <button type="button" onClick={() => { setStale(false); router.refresh(); }}>Tải lại</button>
        </div>
      )}
      <p role="status" className="good">{message}</p>
      {problem && <p className="bad" role="alert">{problem}</p>}

      <ModePanel view={view} busy={busy || !online} onChange={(mode) => change('PUT', 'mode', { mode }, `Đã đổi sang chế độ “${MODES[mode].label}”.`)} />

      <section className="panel" aria-labelledby="tran">
        <h2 id="tran">Trần của trường</h2>
        <p>
          Cả trường được gọi tối đa <strong>{number(view.ceiling.perSecond)} lần mỗi giây</strong>, dồn được {number(view.ceiling.burst)} lần trong một lúc.
          Trần do người vận hành hệ thống đặt; hạn mức bên dưới không được cao hơn.
        </p>
      </section>

      <section className="panel" aria-labelledby="vuot">
        <h2 id="vuot">Số lượt vượt hạn mức trong 24 giờ qua</h2>
        {exceeded.length === 0
          ? <p className="muted">Chưa có lượt nào vượt hạn mức.</p>
          : (
            <div className="scroll" tabIndex={0} role="region" aria-label="Số lượt vượt hạn mức">
              <table>
                <thead><tr><th scope="col">Loại</th><th scope="col">Số lượt</th></tr></thead>
                <tbody>{exceeded.map(([kind, n]) => <tr key={kind}><th scope="row">{KINDS[kind as Kind] ?? (kind === 'tenant' ? 'Cả trường' : kind)}</th><td>{number(n)}</td></tr>)}</tbody>
              </table>
            </div>
          )}
        {view.mode === 'observe' && exceeded.length > 0 && <p className="muted">Đang ở chế độ chỉ theo dõi: những lượt này chưa bị chặn thật.</p>}
      </section>

      <section className="panel" aria-labelledby="mac-dinh">
        <h2 id="mac-dinh">Hạn mức mặc định</h2>
        <div className="scroll" tabIndex={0} role="region" aria-label="Hạn mức mặc định">
          <table>
            <thead><tr><th scope="col">Đối tượng</th><th scope="col">Mỗi giây</th><th scope="col">Dồn tối đa</th><th scope="col">Nguồn</th></tr></thead>
            <tbody>
              {(['ip', 'lms', 'client', 'person'] as const).map((kind) => {
                const own = kind === 'ip' || kind === 'person' ? view.rules.find((rule) => rule.kind === kind) : undefined;
                const limits: Limits = own ?? view.defaults[kind];
                return (
                  <tr key={kind}>
                    <th scope="row">{KINDS[kind]}</th><td>{number(limits.perSecond)}</td><td>{number(limits.burst)}</td>
                    <td>{own ? 'Đã sửa ở bảng ngoại lệ' : 'Mặc định của hệ thống'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="muted">Các con số khởi đầu là ước lượng, hãy chỉnh sau khi xem số lượt vượt ở chế độ chỉ theo dõi.</p>
      </section>

      <section className="panel" aria-labelledby="ngoai-le">
        <h2 id="ngoai-le">Ngoại lệ</h2>
        {view.rules.length === 0
          ? <p className="empty">Chưa có ngoại lệ nào, mọi đối tượng dùng hạn mức mặc định ở trên. Thêm ngoại lệ ở cuối trang khi cần, ví dụ dải IP của LMS.</p>
          : (
            <div className="scroll" tabIndex={0} role="region" aria-label="Các ngoại lệ">
              <table>
                <thead><tr><th scope="col">Loại</th><th scope="col">Dải IP hoặc client id</th><th scope="col">Mỗi giây</th><th scope="col">Dồn tối đa</th><th scope="col">Ghi chú</th><th scope="col">Thao tác</th></tr></thead>
                <tbody>
                  {view.rules.map((rule) => (
                    <tr key={rule.id}>
                      <th scope="row">{KINDS[rule.kind]}</th>
                      <td><code>{rule.network ?? rule.clientId ?? 'Tất cả'}</code></td>
                      <td>{number(rule.perSecond)}</td><td>{number(rule.burst)}</td><td>{rule.note ?? ''}</td>
                      <td>
                        <div className="row-buttons">
                          <button type="button" disabled={busy} onClick={() => setEditing(rule)} aria-label={`Sửa ngoại lệ ${rule.network ?? rule.clientId ?? KINDS[rule.kind]}`}>Sửa</button>
                          <button type="button" disabled={busy || !online} aria-label={`Xoá ngoại lệ ${rule.network ?? rule.clientId ?? KINDS[rule.kind]}`} onClick={() => {
                            if (window.confirm('Xoá ngoại lệ này? Đối tượng đó sẽ dùng hạn mức mặc định.')) void change('DELETE', `rules/${rule.id}`, undefined, 'Đã xoá ngoại lệ.');
                          }}>Xoá</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
      </section>

      <section className="panel" aria-labelledby="them" aria-busy={busy}>
        <h2 id="them">{editing ? 'Sửa ngoại lệ' : 'Thêm ngoại lệ'}</h2>
        <RuleForm key={editing?.id ?? 'moi'} editing={editing} ceiling={view.ceiling.perSecond} busy={busy || !online}
          onCancel={() => setEditing(null)}
          onSave={async (body) => {
            const result = await change(editing ? 'PUT' : 'POST', editing ? `rules/${editing.id}` : 'rules', body, editing ? 'Đã lưu ngoại lệ.' : 'Đã thêm ngoại lệ.');
            if (!result) setEditing(null);
            return result;
          }} />
      </section>
    </>
  );
}

function ModePanel({ view, busy, onChange }: { view: RateLimitView; busy: boolean; onChange: (mode: Mode) => Promise<Problem | null> }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [next, setNext] = useState<Mode>(view.mode);
  const [asking, setAsking] = useState(false);
  useEffect(() => { if (asking) ref.current?.showModal(); }, [asking]);
  const confirm = async () => {
    ref.current?.close();
    await onChange(next);
  };
  return (
    <section className="panel" aria-labelledby="che-do">
      <div className="online-head">
        <h2 id="che-do">Chế độ</h2>
        <span className={view.mode === 'enforce' ? 'tag public' : 'tag staff'}>Đang: {MODES[view.mode].label}</span>
      </div>
      <form onSubmit={(event) => { event.preventDefault(); if (next !== view.mode) setAsking(true); }}>
        <fieldset disabled={busy}>
          <legend>Chọn chế độ</legend>
          {(Object.keys(MODES) as Mode[]).map((mode) => (
            <label key={mode} className="check">
              <input type="radio" name="che-do" value={mode} checked={next === mode} onChange={() => setNext(mode)} />
              {' '}<span><strong>{MODES[mode].label}</strong>. {MODES[mode].about}</span>
            </label>
          ))}
        </fieldset>
        <button type="submit" className="main" disabled={busy || next === view.mode}>Đổi chế độ</button>
      </form>
      {asking && (
        <dialog ref={ref} onClose={() => setAsking(false)} aria-labelledby="xac-nhan-che-do">
          <h2 id="xac-nhan-che-do">Đổi sang “{MODES[next].label}”?</h2>
          <p>{MODES[next].about}</p>
          {next === 'enforce' && !view.hasLms && (
            <p className="alert" role="alert">
              Chưa khai dải IP của LMS. LMS không hiểu lỗi 429: nếu bị chặn, tài liệu mở có thể hiện nhầm là hạn chế. Khi chưa có dải LMS, các đường
              LMS dùng (<code>/server/*</code>) tự ở lại chế độ chỉ theo dõi; hãy khai dải LMS ở phần Ngoại lệ, xem số lượt “đáng lẽ bị chặn” bằng 0 rồi mới bật chặn.
            </p>
          )}
          <div className="row-buttons">
            <button type="button" className="main" onClick={() => void confirm()}>Đổi chế độ</button>
            <button type="button" onClick={() => ref.current?.close()}>Thôi</button>
          </div>
        </dialog>
      )}
    </section>
  );
}

function RuleForm({ editing, ceiling, busy, onSave, onCancel }: {
  editing: Rule | null; ceiling: number; busy: boolean; onCancel: () => void; onSave: (body: object) => Promise<Problem | null>;
}) {
  const [form, setForm] = useState<Form>(editing
    ? { kind: editing.kind, network: editing.network ?? '', clientId: editing.clientId ?? '', perSecond: String(editing.perSecond), burst: String(editing.burst), note: editing.note ?? '' }
    : blank);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (patch: Partial<Form>) => setForm({ ...form, ...patch });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const range = form.kind === 'campus' || form.kind === 'lms';
    const result = await onSave({
      kind: form.kind,
      ...(range && { network: form.network.trim() }),
      ...(form.kind === 'client' && { clientId: form.clientId.trim() }),
      perSecond: Number(form.perSecond), burst: Number(form.burst), note: form.note.trim() || null,
    });
    setErrors(result?.fields ?? (result?.code === 'cidr_overlap' ? { network: result.message ?? 'Dải IP chồng lên một dải đã khai' } : {}));
    if (!result) setForm(blank);
  };
  const summary = Object.values(errors);
  return (
    <form onSubmit={submit} noValidate>
      {summary.length > 1 && <p className="error" role="alert">Có {summary.length} mục chưa đúng, xem bên dưới.</p>}
      <div className="grid">
        <Field id="rl-loai" label="Loại" error={errors.kind}>
          {(aria) => (
            <select {...aria} value={form.kind} disabled={editing !== null && (editing.kind === 'ip' || editing.kind === 'person')} onChange={(e) => set({ kind: e.target.value as Kind })}>
              {(Object.keys(KINDS) as Kind[]).map((kind) => <option key={kind} value={kind}>{KINDS[kind]}</option>)}
            </select>
          )}
        </Field>
        {(form.kind === 'campus' || form.kind === 'lms') && (
          <Field id="rl-dai" label="Dải IP" error={errors.network} hint="Ví dụ 10.20.0.0/24. IP là dữ liệu vận hành của trường, không ghi vào kho mã.">
            {(aria) => <input {...aria} value={form.network} maxLength={50} autoComplete="off" spellCheck={false} onChange={(e) => set({ network: e.target.value })} />}
          </Field>
        )}
        {form.kind === 'client' && (
          <Field id="rl-client" label="Client id của máy" error={errors.clientId} hint="Khai ở màn hình Kết nối máy.">
            {(aria) => <input {...aria} value={form.clientId} maxLength={200} autoComplete="off" spellCheck={false} onChange={(e) => set({ clientId: e.target.value })} />}
          </Field>
        )}
        <Field id="rl-giay" label="Số lần mỗi giây" error={errors.perSecond} hint={`Tối đa bằng trần của trường (${number(ceiling)}).`}>
          {(aria) => <input {...aria} inputMode="numeric" value={form.perSecond} onChange={(e) => set({ perSecond: e.target.value.replace(/\D/g, '') })} />}
        </Field>
        <Field id="rl-don" label="Dồn tối đa" error={errors.burst} hint="Không thấp hơn số lần mỗi giây.">
          {(aria) => <input {...aria} inputMode="numeric" value={form.burst} onChange={(e) => set({ burst: e.target.value.replace(/\D/g, '') })} />}
        </Field>
        <Field id="rl-ghi-chu" label="Ghi chú" error={errors.note} hint="Ví dụ: máy chủ LMS, mạng ký túc xá.">
          {(aria) => <input {...aria} value={form.note} maxLength={200} onChange={(e) => set({ note: e.target.value })} />}
        </Field>
      </div>
      <div className="row-buttons">
        <button type="submit" className="main" disabled={busy}>{editing ? 'Lưu ngoại lệ' : 'Thêm ngoại lệ'}</button>
        {editing && <button type="button" onClick={onCancel}>Thôi</button>}
      </div>
    </form>
  );
}
