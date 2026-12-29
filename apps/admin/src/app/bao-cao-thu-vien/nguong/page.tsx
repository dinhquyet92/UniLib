import { Notice } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { Frame } from '../../../features/bao-cao-thu-vien/frame';
import { read } from '../../../features/bao-cao-thu-vien/read';
import { StandardList } from '../../../features/bao-cao-thu-vien/standard-list';
import { PATH, ROLE, type Standard, yearOf } from '../../../features/bao-cao-thu-vien/types';
import { requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Ngưỡng' };

export default async function Standards({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const year = yearOf((await searchParams).nam);
  const { user, token } = await requireRole(ROLE, `${PATH}/nguong`);
  const data = await read<{ standards: Standard[]; indicators: { key: string; label: string; unit: string }[] }>('standards', token);
  return (
    <Shell user={user} at={PATH}>
      <Frame at="/nguong" year={year} title="Ngưỡng" lead="Mỗi ngưỡng ghi rõ văn bản, ngày áp dụng và người đã đối chiếu.">
        {data && (
          <>
            <Notice>Giá trị nạp sẵn lấy từ bản tổng hợp, chưa xác minh với văn bản gốc. Hãy đọc văn bản, sửa nếu sai, rồi xác nhận từng dòng.</Notice>
            <StandardList standards={data.standards} indicators={data.indicators} />
          </>
        )}
      </Frame>
    </Shell>
  );
}
