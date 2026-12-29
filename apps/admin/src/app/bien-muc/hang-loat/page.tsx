import { EmptyState, ListPage, Notice, Tag } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { Chon } from '../../../features/sua-hang-loat/chon';
import { LanSua } from '../../../features/sua-hang-loat/lan-sua';
import { describeOperation } from '../../../features/sua-hang-loat/mo-ta';
import { type HistoryRow, type Options, type Run, STATES } from '../../../features/sua-hang-loat/types';
import { ApiError, callApi } from '../../../lib/api';
import { when } from '../../../lib/cataloging';
import { currentHost, requireRole, wholeSchool } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Sửa metadata hàng loạt' };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PATH = '/bien-muc/hang-loat';
const API = '/v1/preservation/bulk-edits';

export default async function BulkEditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams;
  const run = typeof raw.lan === 'string' && UUID.test(raw.lan) ? raw.lan : null;
  const { user, token } = await requireRole('cataloger', run ? `${PATH}?lan=${run}` : PATH);
  const host = await currentHost();
  const crumbs = [{ label: 'Kho tài liệu' }, { label: 'Sửa metadata hàng loạt' }];

  // Người phụ trách một cơ sở thấy vì sao không dùng được, không phải một trang lỗi.
  if (!wholeSchool(user)) {
    return (
      <Shell user={user} at={PATH}>
        <ListPage title="Sửa metadata hàng loạt" crumbs={crumbs}>
          <Notice tone="warn">Chỉ biên mục viên toàn trường mới sửa hàng loạt được, vì lượt sửa chạm tới biểu ghi của mọi cơ sở. Hãy nhờ quản trị trường cấp vai trò Biên mục cho toàn trường.</Notice>
        </ListPage>
      </Shell>
    );
  }

  const options = await callApi<Options>(host, `${API}/options`, { token });
  if (!options.enabled) {
    return (
      <Shell user={user} at={PATH}>
        <ListPage title="Sửa metadata hàng loạt" crumbs={crumbs}>
          <Notice tone="info">Tính năng sửa metadata hàng loạt đang tắt ở trường này. Quản trị trường bật ở mục Tính năng.</Notice>
        </ListPage>
      </Shell>
    );
  }

  if (run) {
    let detail: Run;
    try {
      detail = await callApi<Run>(host, `${API}/${run}`, { token });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      return (
        <Shell user={user} at={PATH}>
          <ListPage title="Không thấy lượt sửa này" crumbs={crumbs}>
            <EmptyState title="Lượt sửa không còn" action={<a className="ul-btn" href={PATH}>Về danh sách các lượt</a>}>Liên kết có thể đã cũ, hoặc lượt này thuộc trường khác.</EmptyState>
          </ListPage>
        </Shell>
      );
    }
    return (
      <Shell user={user} at={PATH}>
        <LanSua key={`${detail.id}-${detail.state}`} initial={detail} options={options} />
      </Shell>
    );
  }

  const { edits } = await callApi<{ edits: HistoryRow[] }>(host, API, { token });
  return (
    <Shell user={user} at={PATH}>
      <Chon options={options} />
      <section aria-labelledby="cac-luot" className="ul-content">
        <h2 id="cac-luot">Các lượt đã làm</h2>
        {edits.length === 0 ? (
          <EmptyState title="Chưa có lượt sửa nào">Các lượt bạn tạo sẽ hiện ở đây, kèm nút hoàn tác trong 30 ngày.</EmptyState>
        ) : (
          <div className="ul-content scroll">
            <table>
              <caption>50 lượt gần nhất</caption>
              <thead><tr><th scope="col">Lúc</th><th scope="col">Người làm</th><th scope="col">Việc</th><th scope="col">Biểu ghi</th><th scope="col">Trạng thái</th></tr></thead>
              <tbody>
                {edits.map((edit) => {
                  const [label, tone] = STATES[edit.state];
                  return (
                    <tr key={edit.id}>
                      <th scope="row"><a href={`${PATH}?lan=${edit.id}`}>{when(edit.createdAt)}</a></th>
                      <td>{edit.createdBy ?? 'Không rõ'}</td>
                      <td>{edit.operations.map((op) => describeOperation(op, options.collections ?? [])).join('; ')}</td>
                      <td>{edit.state === 'undone' ? `${edit.undone.toLocaleString('vi')} đã hoàn tác` : edit.applied ? `${edit.applied.toLocaleString('vi')} đã sửa` : (edit.preview?.changed ?? 0).toLocaleString('vi')}</td>
                      <td><Tag tone={tone}>{label}</Tag></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </Shell>
  );
}
