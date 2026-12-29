'use client';
import { Tag } from '@unilib/ui';
import { type FormEvent, Fragment, useState } from 'react';
import { Field } from '../../components/field';
import { type Issue, newKey, showDate, STATUS_NAMES, STATUS_TONES, todayVn } from './types';
import { Result, useAction } from './use-action';

/** Bảng các số chờ nhận và chậm; nhận từng số kèm mã vạch, hoặc chọn nhiều số rồi nhận một lượt. */
export function ReceivePanel({ issues, electronic, showAll }: { issues: readonly Issue[]; electronic: boolean; showAll: boolean }) {
  const { busy, problem, errors, done, run, setProblem, setDone } = useAction();
  const [open, setOpen] = useState<string | null>(null);
  const [date, setDate] = useState(todayVn());
  const [barcode, setBarcode] = useState('');
  const [note, setNote] = useState('');
  const [key, setKey] = useState(newKey); // gửi lại cùng lần nhận không nhận hai lần
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  const receivable = issues.filter(({ status }) => ['expected', 'late', 'claimed', 'missing'].includes(status));
  const start = (issue: Issue) => {
    setOpen(open === issue.id ? null : issue.id);
    setBarcode(issue.suggestedBarcode ?? '');
    setNote('');
    setDate(todayVn());
    setKey(newKey());
  };
  const submit = async (event: FormEvent, issue: Issue) => {
    event.preventDefault();
    const ok = await run<{ barcode: string | null }>(
      'POST', `issues/${issue.id}/receive`,
      { receivedOn: date, barcode: electronic ? undefined : barcode || undefined, requestKey: key, note: note || undefined },
      '', (data) => setDone(`Đã nhận ${issue.label}${data.barcode ? `, mã vạch ${data.barcode}` : ''}.`),
    );
    if (ok) setOpen(null);
  };
  const receiveMany = async () => {
    const chosen = receivable.filter(({ id }) => picked.has(id));
    const names: string[] = [];
    for (const issue of chosen) {
      const body = { receivedOn: todayVn(), requestKey: newKey(), barcode: electronic ? undefined : issue.suggestedBarcode ?? undefined };
      const ok = await run('POST', `issues/${issue.id}/receive`, body, '');
      if (!ok) {
        setProblem(`${issue.label}: không nhận được (${names.length} số trước đó đã nhận). Nhận riêng số này để nhập mã vạch.`);
        return;
      }
      names.push(issue.label);
    }
    setPicked(new Set());
    setDone(`Đã nhận ${names.length} số.`);
  };

  return (
    <section className="panel" aria-labelledby="tc-nhan-so">
      <h2 id="tc-nhan-so">Nhận số</h2>
      <p className="hint">
        {showAll ? 'Mọi số của đăng ký.' : 'Các số đang chờ nhận và chậm, theo ngày dự kiến.'}{' '}
        <a href={showAll ? '?the=nhan-so' : '?the=nhan-so&hien=tat-ca'}>{showAll ? 'Chỉ xem số chờ nhận' : 'Xem cả số đã nhận'}</a>
      </p>
      {issues.length === 0 ? <p className="empty">Không có số nào {showAll ? '' : 'đang chờ nhận. Sinh thêm số dự kiến ở thẻ Chu kỳ và dự báo'}.</p> : (
        <div className="scroll">
          <table>
            <thead><tr><th scope="col">Chọn</th><th scope="col">Số</th><th scope="col">Dự kiến</th>{showAll && <th scope="col">Đã nhận</th>}<th scope="col">Trạng thái</th>{showAll && <th scope="col">Mã vạch</th>}<th scope="col">Việc</th></tr></thead>
            <tbody>
              {issues.map((issue) => {
                const can = receivable.includes(issue);
                return (
                  <Fragment key={issue.id}>
                    <tr>
                      <td>{can && <input type="checkbox" aria-label={`Chọn ${issue.label}`} checked={picked.has(issue.id)} onChange={(e) => setPicked((old) => { const next = new Set(old); if (e.target.checked) next.add(issue.id); else next.delete(issue.id); return next; })} />}</td>
                      <th scope="row">{issue.label}</th>
                      <td>{showDate(issue.expectedOn)}{issue.status === 'late' && ` (chậm ${issue.daysLate} ngày)`}</td>
                      {showAll && <td>{showDate(issue.receivedOn)}</td>}
                      <td><Tag tone={STATUS_TONES[issue.status]}>{STATUS_NAMES[issue.status]}</Tag></td>
                      {showAll && <td>{issue.barcode ?? ''}</td>}
                      <td>{can && <button type="button" aria-expanded={open === issue.id} onClick={() => start(issue)}>Nhận số</button>}</td>
                    </tr>
                    {open === issue.id && (
                      <tr>
                        <td colSpan={showAll ? 7 : 5}>
                          <form noValidate onSubmit={(event) => submit(event, issue)} aria-label={`Nhận ${issue.label}`}>
                            <div className="grid">
                              <Field id={`${issue.id}-ngay`} label="Ngày nhận" error={errors.receivedOn}>
                                {(aria) => <input {...aria} type="date" value={date} onChange={(e) => setDate(e.target.value)} />}
                              </Field>
                              {!electronic && (
                                <Field id={`${issue.id}-mv`} label="Mã vạch" error={errors.barcode} hint={issue.suggestedBarcode ? 'Đã gợi ý theo tiền tố của đăng ký; quét mã khác nếu thư viện dán nhãn riêng.' : 'Đăng ký chưa có tiền tố mã vạch: hãy quét hoặc nhập mã.'}>
                                  {(aria) => <input {...aria} value={barcode} onChange={(e) => setBarcode(e.target.value)} autoComplete="off" />}
                                </Field>
                              )}
                              <Field id={`${issue.id}-gc`} label="Ghi chú" error={errors.note}>
                                {(aria) => <input {...aria} value={note} onChange={(e) => setNote(e.target.value)} autoComplete="off" />}
                              </Field>
                            </div>
                            <button type="submit" className="main" disabled={busy}>Ghi nhận</button>
                          </form>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Result problem={problem} done={done} />
      {picked.size > 0 && <button type="button" onClick={receiveMany} disabled={busy}>Nhận {picked.size} số đã chọn (hôm nay, mã vạch gợi ý)</button>}
    </section>
  );
}
