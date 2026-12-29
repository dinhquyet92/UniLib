import type { Metadata } from 'next';
import { Shell } from '../../components/shell';
import { callApi } from '../../lib/api';
import { currentHost, requireRole } from '../../lib/auth';
import { when } from '../../lib/cataloging';
import { STATES, type SubmissionState, type SubmissionSummary, TONES } from '../../lib/submissions';

export const metadata: Metadata = { title: 'Luận văn' };

/** Thứ tự theo việc của thư viện: phần chờ mình trước. */
const FILTERS: [string, string][] = [
  ['library_review', STATES.library_review], ['approved', STATES.approved], ['changes_requested', STATES.changes_requested],
  ['advisor_review', STATES.advisor_review], ['unit_review', STATES.unit_review], ['published', STATES.published], ['rejected', STATES.rejected], ['all', 'Tất cả'],
];

export default async function Queue({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const asked = typeof raw.state === 'string' ? raw.state : '';
  const state = FILTERS.some(([value]) => value === asked) ? asked : 'library_review';
  const { user, token } = await requireRole('repository_manager', `/luan-van${state === 'library_review' ? '' : `?state=${state}`}`);
  const rows = await callApi<SubmissionSummary[]>(await currentHost(), `/v1/repository/submissions?state=${state}`, { token });
  return (
    <Shell user={user} at="/luan-van">
      <div className="head">
        <h1>Luận văn</h1>
      </div>
      <ul className="filters" aria-label="Lọc theo trạng thái">
        {FILTERS.map(([value, label]) => (
          <li key={value}><a href={value === 'library_review' ? '/luan-van' : `/luan-van?state=${value}`} aria-current={value === state ? 'true' : undefined}>{label}</a></li>
        ))}
      </ul>
      {rows.length === 0 ? (
        <p className="empty">
          {state === 'library_review' ? 'Không có luận văn nào đang chờ thư viện duyệt.' : 'Không có luận văn nào ở trạng thái này.'}
        </p>
      ) : (
        <ul className="records">
          {rows.map((row) => (
            <li key={row.id}>
              <div>
                <h2><a href={`/luan-van/${row.id}`}>{row.title}</a></h2>
                <p>{[row.submitter, row.target].join(' · ')}</p>
              </div>
              <div className="record-side">
                {row.restricted && <span className="tag error">Hạn chế</span>}
                <span className={`tag ${TONES[row.state as SubmissionState] ?? ''}`}>{STATES[row.state]}</span>
                {row.submittedAt && <small>Nộp lần đầu {when(row.submittedAt)}</small>}
                <small>Đổi lúc {when(row.updatedAt)}</small>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}
