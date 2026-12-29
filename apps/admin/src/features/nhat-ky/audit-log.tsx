'use client';
import { type FormEvent, useEffect, useState } from 'react';
import { Field } from '../../components/field';
import { explain, type Problem, sendTo } from '../../lib/send';
import { ACTIONS, type Entry, type Page } from './types';

const time = (iso: string) => new Intl.DateTimeFormat('vi', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date(iso));
/** Ô chọn ngày theo giờ Việt Nam: đầu ngày của `from`, hết ngày của `to` (loại trừ). */
const startOf = (day: string) => new Date(`${day}T00:00:00+07:00`).toISOString();
const endOf = (day: string) => new Date(new Date(`${day}T00:00:00+07:00`).getTime() + 86_400_000).toISOString();
const who = (entry: Entry) => entry.actorName ?? (entry.actorKind === 'system' ? 'Hệ thống' : entry.actorKind === 'client' ? `Máy ${String(entry.detail.client ?? '')}`.trim() : 'Người dùng');

interface Filters { from: string; to: string; action: string; actor: string; resource: string; ip: string }

function query(filters: Filters, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams(extra);
  if (filters.from) params.set('from', startOf(filters.from));
  if (filters.to) params.set('to', endOf(filters.to));
  for (const key of ['action', 'actor', 'resource', 'ip'] as const) if (filters[key].trim()) params.set(key, filters[key].trim());
  return params.toString();
}

export function AuditLog({ first, defaultFrom }: { first: Page; defaultFrom: string }) {
  const initial: Filters = { from: defaultFrom, to: '', action: '', actor: '', resource: '', ip: '' };
  const [filters, setFilters] = useState<Filters>(initial);
  const [applied, setApplied] = useState<Filters>(initial);
  const [items, setItems] = useState<readonly Entry[]>(first.items);
  const [cursor, setCursor] = useState<string | null>(first.nextCursor);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => { window.removeEventListener('online', sync); window.removeEventListener('offline', sync); };
  }, []);

  const load = async (next: Filters, after: string | null) => {
    setBusy(true);
    setProblem(null);
    setErrors({});
    const sent = await sendTo<Page>('nhat-ky', 'GET', `?${query(next, { limit: '50', ...(after && { cursor: after }) })}`);
    setBusy(false);
    if (!sent.ok) {
      if (sent.problem.fields) setErrors(sent.problem.fields);
      else setProblem(sent.problem);
      return;
    }
    setApplied(next);
    setItems(after ? [...items, ...sent.data.items] : sent.data.items);
    setCursor(sent.data.nextCursor);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void load(filters, null);
  };
  const clear = () => {
    const open = { ...initial, from: '' };
    setFilters(open);
    void load(open, null);
  };

  return (
    <>
      {!online && <p className="notice" role="status">Máy này đang mất mạng. Danh sách đã tải vẫn xem được, nhưng chưa lọc hay xem thêm được.</p>}
      <p className="notice" role="note">Dữ liệu được giữ {first.retentionMonths} tháng. Xem khoảng rộng hơn 31 ngày hoặc không chọn ngày bắt đầu, và xuất CSV, đều được ghi vào nhật ký.</p>

      <form className="panel" onSubmit={submit} noValidate aria-label="Bộ lọc">
        <div className="grid">
          <Field id="nk-tu" label="Từ ngày" error={errors.from}>
            {(aria) => <input {...aria} type="date" value={filters.from} onChange={(e) => setFilters({ ...filters, from: e.target.value })} />}
          </Field>
          <Field id="nk-den" label="Đến hết ngày" error={errors.to}>
            {(aria) => <input {...aria} type="date" value={filters.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} />}
          </Field>
          <Field id="nk-hanh-dong" label="Hành động" error={errors.action} hint="Ví dụ access.denied, hoặc rate_limit.* cho cả nhóm.">
            {(aria) => <input {...aria} value={filters.action} maxLength={100} autoComplete="off" spellCheck={false} onChange={(e) => setFilters({ ...filters, action: e.target.value })} />}
          </Field>
          <Field id="nk-nguoi" label="Mã người thao tác" error={errors.actor} hint="Mã nội bộ của người, dạng 8-4-4-4-12.">
            {(aria) => <input {...aria} value={filters.actor} maxLength={36} autoComplete="off" spellCheck={false} onChange={(e) => setFilters({ ...filters, actor: e.target.value })} />}
          </Field>
          <Field id="nk-doi-tuong" label="Đối tượng" error={errors.resource}>
            {(aria) => <input {...aria} value={filters.resource} maxLength={200} autoComplete="off" spellCheck={false} onChange={(e) => setFilters({ ...filters, resource: e.target.value })} />}
          </Field>
          <Field id="nk-ip" label="Địa chỉ IP" error={errors.ip}>
            {(aria) => <input {...aria} value={filters.ip} maxLength={45} autoComplete="off" spellCheck={false} onChange={(e) => setFilters({ ...filters, ip: e.target.value })} />}
          </Field>
        </div>
        <div className="row-buttons">
          <button type="submit" className="main" disabled={busy || !online}>Lọc</button>
          <button type="button" onClick={clear} disabled={busy}>Bỏ lọc</button>
          <Export filters={filters} online={online} />
        </div>
      </form>

      {problem && (
        <div className="alert" role="alert">
          <h2>Không tải được nhật ký</h2>
          <p>{problem.status === 401 ? 'Phiên làm việc đã hết. Hãy đăng nhập lại.' : explain(problem)}</p>
          {problem.status === 401
            ? <a href="/api/auth/login?lai=1&ve=%2Fnhat-ky">Đăng nhập lại</a>
            : <button type="button" onClick={() => void load(applied, null)}>Thử lại</button>}
        </div>
      )}

      <section className="panel" aria-labelledby="ds" aria-busy={busy}>
        <h2 id="ds">Kết quả{items.length > 0 ? ` (${items.length}${cursor ? '+' : ''})` : ''}</h2>
        {busy && items.length === 0 && <div className="skel-lines" aria-hidden="true"><span className="skel" style={{ height: 22 }} /><span className="skel" style={{ height: 22 }} /><span className="skel" style={{ height: 22 }} /></div>}
        {!busy && items.length === 0 && !problem && (
          <div className="empty">
            <p>Không có thao tác nào khớp bộ lọc.</p>
            <button type="button" onClick={clear}>Bỏ lọc</button>
          </div>
        )}
        {items.length > 0 && (
          <div className="scroll" tabIndex={0} role="region" aria-label="Danh sách thao tác">
            <table>
              <thead>
                <tr><th scope="col">Thời gian</th><th scope="col">Ai</th><th scope="col">Hành động</th><th scope="col">Đối tượng</th><th scope="col">IP</th><th scope="col">Chi tiết</th></tr>
              </thead>
              <tbody>
                {items.map((entry) => (
                  <tr key={entry.id}>
                    <td>{time(entry.at)}</td>
                    <td>{who(entry)}</td>
                    <td>{ACTIONS[entry.action] ?? entry.action}{ACTIONS[entry.action] && <><br /><code className="muted">{entry.action}</code></>}</td>
                    <td><code>{entry.resource}</code></td>
                    <td>{entry.ip ?? <span className="muted">Không rõ</span>}</td>
                    <td>
                      {Object.keys(entry.detail).length === 0
                        ? <span className="muted">Không có</span>
                        : <details><summary>Mở rộng</summary><pre>{JSON.stringify(entry.detail, null, 2)}</pre></details>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {cursor && <button type="button" disabled={busy || !online} onClick={() => void load(applied, cursor)}>{busy ? 'Đang tải…' : 'Xem thêm'}</button>}
      </section>
    </>
  );
}

/** Xuất CSV theo đúng bộ lọc đang nhập. Cần chọn khoảng ngày; cần đăng nhập lại gần đây (STEP_UP) thì chỉ đường. */
function Export({ filters, online }: { filters: Filters; online: boolean }) {
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'busy' } | { kind: 'error'; text: string; relogin?: boolean }>({ kind: 'idle' });
  const run = async () => {
    if (!filters.from || !filters.to) return setState({ kind: 'error', text: 'Hãy chọn cả “Từ ngày” và “Đến hết ngày” để xuất.' });
    setState({ kind: 'busy' });
    try {
      const response = await fetch(`/api/nhat-ky/export?${query(filters)}`);
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as Problem;
        if (data.code === 'reauth_required') return setState({ kind: 'error', text: 'Xuất nhật ký cần đăng nhập lại trong 15 phút gần đây.', relogin: true });
        if (data.code === 'too_many_rows') return setState({ kind: 'error', text: `${data.message ?? 'Quá nhiều dòng.'} Hãy chọn khoảng ngày hẹp hơn hoặc thêm bộ lọc.` });
        return setState({ kind: 'error', text: explain({ ...data, status: response.status }) });
      }
      const url = URL.createObjectURL(await response.blob());
      const link = Object.assign(document.createElement('a'), { href: url, download: 'nhat-ky.csv' });
      link.click();
      URL.revokeObjectURL(url);
      setState({ kind: 'idle' });
    } catch {
      setState({ kind: 'error', text: explain({ status: 0 }) });
    }
  };
  return (
    <>
      <button type="button" onClick={() => void run()} disabled={!online || state.kind === 'busy'}>{state.kind === 'busy' ? 'Đang xuất…' : 'Xuất CSV'}</button>
      {state.kind === 'error' && (
        <p className="error" role="alert">
          {state.text}{' '}
          {state.relogin && <a href="/api/auth/login?lai=1&ve=%2Fnhat-ky">Đăng nhập lại</a>}
        </p>
      )}
    </>
  );
}
