import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { callApi } from '../../../lib/api';
import { currentHost, requireRole } from '../../../lib/auth';
import { when } from '../../../lib/cataloging';
import { STATES, type SubmissionSummary, TONES, type UnitQueue } from '../../../lib/submissions';

export const metadata: Metadata = { title: 'Duyệt theo khoa' };

export default async function UnitReviews() {
  const { user, token } = await requireRole(['unit_reviewer', 'repository_restricted'], '/luan-van/duyet-khoa');
  const { units, waiting, handled } = await callApi<UnitQueue>(await currentHost(), '/v1/unit-reviews', { token });
  return (
    <Shell user={user} at="/luan-van/duyet-khoa">
      <div className="head"><h1>Duyệt theo khoa</h1></div>
      <p className="muted lead">
        {units.length ? `Bạn duyệt cho: ${units.map(({ name }) => name).join(', ')}.` : 'Bạn không phải người duyệt của khoa nào. Ở đây chỉ có đề tài hạn chế, mà người duyệt của khoa không mở được.'}
      </p>
      <h2>Đang chờ ({waiting.length})</h2>
      {waiting.length === 0 ? <p className="empty">Không có luận văn nào đang chờ khoa duyệt.</p> : <List rows={waiting} />}
      {handled.length > 0 && (
        <>
          <h2>Đã qua khoa</h2>
          <List rows={handled} />
        </>
      )}
    </Shell>
  );
}

const List = ({ rows }: { rows: SubmissionSummary[] }) => (
  <ul className="records">
    {rows.map((row) => (
      <li key={row.id}>
        <div>
          <h3><a href={`/luan-van/duyet-khoa/${row.id}`}>{row.title}</a></h3>
          <p>{[row.submitter, row.target].join(' · ')}</p>
        </div>
        <div className="record-side">
          {row.restricted && <span className="tag error">Hạn chế</span>}
          <span className={`tag ${TONES[row.state] ?? ''}`}>{STATES[row.state]}</span>
          <small>Đổi lúc {when(row.updatedAt)}</small>
        </div>
      </li>
    ))}
  </ul>
);
