import './luan-van.css';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { NewSubmission } from '../../../components/new-submission';
import { callApi } from '../../../lib/api';
import { accessToken, currentHost, me } from '../../../lib/auth';
import { STATES, type SubmissionSummary, TONES, when } from '../../../lib/submissions';

export const metadata: Metadata = { title: 'Luận văn của tôi' };

export default async function Theses() {
  const [user, token] = await Promise.all([me(), accessToken()]);
  if (!user || !token) redirect('/api/auth/login?ve=/tai-khoan/luan-van');
  if (user.kind !== 'member') redirect('/tai-khoan');
  const host = await currentHost();
  const [{ submissions, reviewing }, targets] = await Promise.all([
    callApi<{ submissions: SubmissionSummary[]; reviewing: SubmissionSummary[] }>(host, '/v1/submissions/mine', { token }),
    callApi<{ id: string; label: string }[]>(host, '/v1/submissions/targets', { token }),
  ]);
  const waiting = reviewing.filter(({ state }) => state === 'advisor_review').length;
  return (
    <main className="wide lv">
      <p className="lv-back"><a href="/tai-khoan">Tài khoản</a></p>
      <h1>Luận văn</h1>
      {reviewing.length > 0 && (
        <section>
          <h2>Chờ tôi duyệt{waiting > 0 && ` (${waiting})`}</h2>
          <p className="muted">Bạn là giảng viên hướng dẫn của các luận văn này.</p>
          <List rows={reviewing} withSubmitter />
        </section>
      )}
      <section>
        <h2>Luận văn của tôi</h2>
        {submissions.length === 0 ? <p className="muted">Bạn chưa nộp luận văn nào.</p> : <List rows={submissions} />}
      </section>
      <section>
        <h2>Nộp luận văn mới</h2>
        {targets.length === 0
          ? <p className="muted">Thư viện chưa mở nhận nộp luận văn trên hệ thống. Hãy hỏi thư viện của trường.</p>
          : <NewSubmission targets={targets} />}
      </section>
    </main>
  );
}

function List({ rows, withSubmitter = false }: { rows: SubmissionSummary[]; withSubmitter?: boolean }) {
  return (
    <ul className="lv-list">
      {rows.map((row) => (
        <li key={row.id}>
          <div>
            <a href={`/tai-khoan/luan-van/${row.id}`}>{row.title}</a>
            <small>{[withSubmitter && row.submitter, row.target, `cập nhật ${when(row.updatedAt)}`].filter(Boolean).join(' · ')}</small>
          </div>
          <span className={`tag ${TONES[row.state] ?? ''}`}>{STATES[row.state]}</span>
        </li>
      ))}
    </ul>
  );
}
