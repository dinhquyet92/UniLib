'use client';
import { Tag } from '@unilib/ui';
import { Fragment, useState } from 'react';
import { Field } from '../../components/field';
import { type Issue, MISSING_REASONS, showDate, STATUS_NAMES, STATUS_TONES } from './types';
import { Result, useAction } from './use-action';

/**
 * Số chậm, đã đòi và thiếu. Chọn các số chậm rồi tải CSV gửi nhà cung cấp; gửi xong bấm "Đã gửi đòi" để ghi lại mỗi số một lần đòi.
 * Hệ thống không tự gửi thư cho nhà cung cấp.
 */
export function ClaimsPanel({ issues, vendorId }: { issues: readonly Issue[]; vendorId: string | null }) {
  const { busy, problem, errors, done, run, setDone, setProblem } = useAction();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [to, setTo] = useState<'missing' | 'unavailable'>('missing');
  const [reason, setReason] = useState('never_received');
  const [note, setNote] = useState('');
  const rows = issues.filter(({ status }) => ['late', 'claimed', 'missing'].includes(status));
  const claimable = rows.filter(({ status }) => status === 'late');
  const chosen = claimable.filter(({ id }) => picked.has(id));
  const csv = `/api/tap-chi/claims?format=csv${vendorId ? `&vendor=${vendorId}` : ''}&ids=${chosen.map(({ id }) => id).join(',')}`;

  const sent = async () => {
    if (!window.confirm(`Xác nhận đã gửi đòi ${chosen.length} số cho nhà cung cấp?`)) return;
    let count = 0;
    for (const issue of chosen) {
      if (!(await run('POST', `issues/${issue.id}/claim`, { channel: 'file' }, ''))) {
        setProblem(`${issue.label}: chưa ghi được lần đòi (${count} số trước đó đã ghi).`);
        return;
      }
      count += 1;
    }
    setPicked(new Set());
    setDone(`Đã ghi ${count} lần đòi.`);
  };
  const mark = async (issue: Issue) => {
    const ok = await run('POST', `issues/${issue.id}/status`, { to, reason: to === 'missing' ? reason : undefined, note: note || undefined }, to === 'missing' ? `Đã ghi ${issue.label} là thiếu.` : `Đã ghi ${issue.label} không phát hành.`);
    if (ok) setOpen(null);
  };

  return (
    <section className="panel" aria-labelledby="tc-thieu">
      <h2 id="tc-thieu">Số thiếu và đòi số</h2>
      {rows.length === 0 ? <p className="empty">Không có số nào chậm, đang đòi hay thiếu.</p> : (
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Chọn</th><th scope="col">Số</th><th scope="col">Dự kiến</th><th scope="col">Trạng thái</th><th scope="col">Việc</th></tr></thead>
            <tbody>
              {rows.map((issue) => (
                <Fragment key={issue.id}>
                  <tr>
                    <td>{issue.status === 'late' && <input type="checkbox" aria-label={`Chọn ${issue.label}`} checked={picked.has(issue.id)} onChange={(e) => setPicked((old) => { const next = new Set(old); if (e.target.checked) next.add(issue.id); else next.delete(issue.id); return next; })} />}</td>
                    <th scope="row">{issue.label}{issue.note && <small className="muted" style={{ display: 'block', fontWeight: 400 }}>{issue.note}</small>}</th>
                    <td>{showDate(issue.expectedOn)}</td>
                    <td><Tag tone={STATUS_TONES[issue.status]}>{STATUS_NAMES[issue.status]}</Tag>{issue.missingReason && ` (${MISSING_REASONS[issue.missingReason] ?? issue.missingReason})`}{issue.claimCount > 0 && ` · đã đòi ${issue.claimCount} lần`}</td>
                    <td>{issue.status !== 'missing' && <button type="button" aria-expanded={open === issue.id} onClick={() => { setOpen(open === issue.id ? null : issue.id); setNote(''); setTo('missing'); }}>Ghi nhận khác</button>}</td>
                  </tr>
                  {open === issue.id && (
                    <tr>
                      <td colSpan={5}>
                        <form noValidate onSubmit={(e) => { e.preventDefault(); void mark(issue); }} aria-label={`Ghi nhận ${issue.label}`}>
                          <div className="grid">
                            <Field id={`${issue.id}-to`} label="Ghi nhận">
                              {(aria) => (
                                <select {...aria} value={to} onChange={(e) => setTo(e.target.value as typeof to)}>
                                  <option value="missing">Số thiếu</option>
                                  {issue.status === 'late' && <option value="unavailable">Không phát hành</option>}
                                </select>
                              )}
                            </Field>
                            {to === 'missing' && (
                              <Field id={`${issue.id}-ly`} label="Lý do" error={errors.reason}>
                                {(aria) => <select {...aria} value={reason} onChange={(e) => setReason(e.target.value)}>{Object.entries(MISSING_REASONS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>}
                              </Field>
                            )}
                            <Field id={`${issue.id}-gc`} label={to === 'unavailable' ? 'Lý do không phát hành' : 'Ghi chú'} error={errors.note}>
                              {(aria) => <input {...aria} value={note} onChange={(e) => setNote(e.target.value)} autoComplete="off" />}
                            </Field>
                          </div>
                          <button type="submit" disabled={busy}>Lưu</button>
                        </form>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Result problem={problem} done={done} />
      {chosen.length > 0 && (
        <p>
          <a className="ul-btn" href={csv} download>Tải CSV đòi {chosen.length} số</a>{' '}
          <button type="button" className="main" onClick={sent} disabled={busy}>Đã gửi đòi</button>
        </p>
      )}
    </section>
  );
}
