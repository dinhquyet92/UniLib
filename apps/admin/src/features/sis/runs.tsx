'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { when } from '../../lib/cataloging';
import { explain, sendTo } from '../../lib/send';
import type { Run } from './types';

const KIND: Record<Run['kind'], string> = { people: 'Người học, cán bộ', sections: 'Học phần, lớp', enrolments: 'Danh sách lớp' };
const STATUS: Record<Run['status'], [string, string]> = { done: ['Đã nhập', 'public'], blocked: ['Bị chặn', 'staff'], failed: ['Không đọc được', 'error'] };

/** Các lần đồng bộ gần đây; lần bị cầu dao chặn thì duyệt ở đây. */
export function Runs({ runs }: { runs: readonly Run[] }) {
  const router = useRouter();
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const approve = async ({ id, name }: Run) => {
    if (!window.confirm(`Vẫn nhập “${name}”? Hãy so với Quản lý đào tạo trước khi đồng ý.`)) return;
    setBusy(true);
    setMessage('');
    setProblem('');
    const sent = await sendTo('dao-tao', 'POST', `runs/${id}/approve`);
    setBusy(false);
    if (sent.ok) setMessage(`Đã duyệt “${name}”. Tệp được nhập trong vài phút nữa.`);
    else setProblem(explain(sent.problem));
    router.refresh();
  };
  return (
    <section className="panel" aria-labelledby="gan-day">
      <h2 id="gan-day">Các lần đồng bộ gần đây</h2>
      <p role="status" className="good">{message}</p>
      {problem && <p className="bad" role="alert">{problem}</p>}
      {runs.length === 0 ? <p className="empty">Chưa có lần nào.</p> : (
        <ul className="records">
          {runs.map((run) => (
            <li key={run.id}>
              <div>
                <h3>{run.name}</h3>
                <p>{KIND[run.kind]} · {run.by ?? 'tự động'}, {when(run.createdAt)}</p>
                <p>{summaryOf(run)}</p>
                {run.approvedBy && <p>{run.approvedBy} đã duyệt, {when(run.approvedAt!)}</p>}
                {run.problems.length > 0 && (
                  <details open={run.waiting}>
                    <summary>{run.status === 'blocked' ? 'Vì sao bị chặn' : 'Dòng có lỗi'}</summary>
                    <ul>{run.problems.map((text) => <li key={text}>{text}</li>)}</ul>
                  </details>
                )}
              </div>
              <div className="record-side">
                <span className={`tag ${STATUS[run.status][1]}`}>{STATUS[run.status][0]}</span>
                {run.waiting && <button type="button" disabled={busy} onClick={() => void approve(run)}>Vẫn nhập</button>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function summaryOf({ kind, status, summary }: Run): string {
  const n = (key: string) => (summary[key] ?? 0).toLocaleString('vi');
  if (status === 'failed') return 'Chưa ghi gì. Sửa tệp rồi gửi lại.';
  if (status === 'blocked') return kind === 'people' ? `Chưa ghi gì: ${n('stopped')} trên ${n('active')} người sẽ ngừng hoạt động.` : `Chưa ghi gì: ${n('removed')} người sẽ bị bỏ khỏi lớp.`;
  const parts = [`${n('new')} mới`, `${n('update')} cập nhật`, `${n('error')} lỗi`];
  if (kind === 'people') parts.push(`${n('stopped')} ngừng hoạt động`);
  if (kind === 'enrolments') parts.push(`${n('removed')} bỏ khỏi lớp`);
  return parts.join(', ');
}
