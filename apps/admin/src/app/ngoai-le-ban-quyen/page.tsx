import type { Metadata } from 'next';
import { LicenceExceptions } from '../../components/licence-exceptions';
import { Shell } from '../../components/shell';
import { ApiError, callApi } from '../../lib/api';
import { currentHost, hasRole, requireRole, wholeSchool } from '../../lib/auth';
import { EXCEPTION_TABS, type ExceptionList, type ExceptionTab, type RecordDocuments } from '../../lib/exceptions';

export const metadata: Metadata = { title: 'Ngoại lệ bản quyền' };

export default async function Exceptions({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const tab: ExceptionTab = typeof raw.muc === 'string' && Object.hasOwn(EXCEPTION_TABS, raw.muc) ? (raw.muc as ExceptionTab) : 'pending';
  const asked = typeof raw['bieu-ghi'] === 'string' && /^[0-9a-f-]{36}$/i.test(raw['bieu-ghi']) ? raw['bieu-ghi'] : null;
  const path = `/ngoai-le-ban-quyen${asked ? `?bieu-ghi=${asked}` : tab === 'pending' ? '' : `?muc=${tab}`}`;
  const { user, token } = await requireRole(['copyright_officer', 'repository_manager', 'cataloger'], path);
  const host = await currentHost();
  const [view, record] = await Promise.all([
    callApi<ExceptionList>(host, `/v1/access/exceptions?tab=${tab}`, { token }),
    asked ? callApi<RecordDocuments>(host, `/v1/access/exceptions/records/${asked}`, { token }).catch((error: unknown) => {
      if (error instanceof ApiError && [400, 404].includes(error.status)) return null;
      throw error;
    }) : null,
  ]);
  return (
    <Shell user={user} at="/ngoai-le-ban-quyen">
      <div className="head"><h1>Ngoại lệ bản quyền</h1></div>
      <p className="muted lead">
        Căn cứ để dùng tài liệu mà không cần xin phép. Mỗi tài liệu chọn đúng một loại, ghi người tra và ngày tra thị trường, và cần người khác duyệt.
        Duyệt căn cứ không tự mở tài liệu.
      </p>
      <LicenceExceptions key={`${tab}-${asked}`} initial={view} initialTab={tab} record={record} cataloger={hasRole(user, 'cataloger')}
        propose={wholeSchool(user) || hasRole(user, 'copyright_officer') || hasRole(user, 'repository_manager')} />
    </Shell>
  );
}
