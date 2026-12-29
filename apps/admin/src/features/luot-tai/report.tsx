import { EmptyState, Notice, Tile, Tiles } from '@unilib/ui';
import { callApi } from '../../lib/api';
import { currentHost } from '../../lib/auth';
import { KINDS } from '../../lib/cataloging';
import { Table } from '../thong-ke/table';
import { type Maybe, month, number, small } from '../thong-ke/types';
import { CounterFiles } from './counter-files';
import { day, type Group, GROUPS, METRICS, monthsBefore, thisMonth, type UsageReport } from './types';

/** Phần nội dung, tải sau khung trang nên trang có trạng thái đang tải mà vẫn chuyển hướng đăng nhập đúng mã. */
export async function Report({ months, group, token, retry }: { months: number; group: Group; token: string; retry: string }) {
  const to = thisMonth();
  let data: Maybe<UsageReport>;
  try {
    data = await callApi(await currentHost(), `/v1/analytics/usage?from=${monthsBefore(to, months - 1)}&to=${to}&group=${group}`, { token });
  } catch (error) {
    console.error('Không tải được thống kê lượt tải:', (error as Error).message);
    return <Notice tone="bad">Chưa tải được số liệu. Máy chủ có thể đang bận. <a href={retry}>Thử lại</a></Notice>;
  }
  if (!data.enabled) return <Notice>Tính năng Thống kê đang tắt. Quản trị trường bật ở mục Tính năng. Lượt dùng vẫn được đếm trong lúc tắt.</Notice>;
  if (data.totals.totalInvestigations === 0) {
    return (
      <>
        <EmptyState title={data.since ? `Chưa có số liệu từ ngày ${day(data.since)}` : 'Chưa có số liệu'}>
          Số liệu được gom mỗi giờ một lần. Có người xem hay tải tài liệu thì khoảng một giờ sau sẽ thấy ở đây.
        </EmptyState>
        <CounterFiles thisMonth={to} />
      </>
    );
  }
  return <Filled data={data} />;
}

function Filled({ data }: { data: UsageReport }) {
  const { totals } = data;
  const heading = GROUPS.find(([, id]) => id === data.group)![2];
  const label = (row: UsageReport['rows'][number]) => {
    if (data.group === 'month') return month(row.key!);
    if (data.group === 'type') return row.key === null ? 'Tài liệu đã xoá' : KINDS[row.key] ?? row.key;
    return row.key === null ? 'Chưa vào bộ sưu tập nào' : row.label ?? 'Bộ sưu tập chưa đặt tên';
  };
  return (
    <>
      <Tiles>
        <Tile value={number.format(totals.totalRequests)} label="Lượt đọc, tải" hint={`${number.format(totals.uniqueRequests)} lượt duy nhất`} />
        <Tile value={number.format(totals.totalInvestigations)} label="Lượt xem tài liệu" hint={`${number.format(totals.uniqueInvestigations)} lượt duy nhất`} />
        <Tile value={number.format(data.robots)} label="Đã loại vì là robot" />
      </Tiles>
      {data.dropped > 0 && <Notice>Có {number.format(data.dropped)} lượt không ghi được vì hệ thống quá tải, nên số thật cao hơn một chút.</Notice>}

      <section className="panel" aria-labelledby="nhom">
        <h2 id="nhom">{heading}</h2>
        <Table label={`Lượt dùng ${heading.toLowerCase()}`} head={['Nhóm', ...METRICS.map(([, name]) => name)]} rows={data.rows.map((row) => ({
          key: row.key ?? '', cells: [label(row), ...METRICS.map(([metric]) => (row[metric] === null ? 'ẩn' : number.format(row[metric])))],
        }))} />
        {data.group !== 'month' && (
          <p className="hint">
            Số dưới 5 được ẩn; có khi ẩn thêm một nhóm nữa để không trừ ra được từ tổng.
            {data.group === 'collection' && ' Tài liệu nằm ở nhiều bộ sưu tập được tính cho từng bộ.'}
          </p>
        )}
      </section>

      <section className="panel" aria-labelledby="nhieu">
        <h2 id="nhieu">Tài liệu được đọc, tải nhiều nhất</h2>
        {data.top.length === 0 ? <p className="empty">Chưa tài liệu nào có từ 5 lượt đọc, tải trong kỳ.</p> : (
          <Table label="Tài liệu được đọc, tải nhiều nhất" head={['Nhan đề', ...METRICS.map(([, name]) => name)]} rows={data.top.map((item) => ({
            key: item.instanceId, cells: [item.title ?? 'Tài liệu đã xoá', ...METRICS.map(([metric]) => small(item[metric]))],
          }))} />
        )}
      </section>

      <CounterFiles thisMonth={data.to} />

      <p className="hint">
        {data.since && `Đếm từ ngày ${day(data.since)}. `}
        Lượt xem gồm mở trang tài liệu và mọi lượt đọc, tải. Bấm lại trong 30 giây tính một lượt; duy nhất là mỗi người, mỗi tài liệu, mỗi giờ một lượt.
      </p>
    </>
  );
}
