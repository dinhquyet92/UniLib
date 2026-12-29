import { EmptyState, FilterBar } from '@unilib/ui';
import type { Metadata } from 'next';
import { Shell } from '../../../components/shell';
import { CollectionForm } from '../../../features/bao-cao-thu-vien/collection-form';
import { FacilityForm } from '../../../features/bao-cao-thu-vien/facility-form';
import { Frame, YearPicker } from '../../../features/bao-cao-thu-vien/frame';
import { read } from '../../../features/bao-cao-thu-vien/read';
import { type Collection, type Facility, PATH, ROLE, thisYear, yearOf } from '../../../features/bao-cao-thu-vien/types';
import { requireRole } from '../../../lib/auth';

export const metadata: Metadata = { title: 'Cơ sở và nội sinh' };

export default async function Facilities({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const year = yearOf((await searchParams).nam);
  const at = `${PATH}/co-so`;
  const { user, token } = await requireRole(ROLE, `${at}?nam=${year}`);
  const [data, marks] = await Promise.all([read<{ facilities: Facility[] }>(`facilities?year=${year}`, token), read<{ collections: Collection[] }>('collections', token)]);
  return (
    <Shell user={user} at={PATH}>
      <Frame at="/co-so" year={year} title="Cơ sở và nội sinh" lead="Số liệu hệ thống không tự đếm được. Còn cơ sở nào chưa nhập thì báo cáo ghi “Chưa có số liệu”.">
        {data && marks && (
          <>
            <FilterBar><YearPicker action={at} year={year} last={thisYear()} /></FilterBar>
            {data.facilities.length === 0 && <EmptyState title="Trường chưa khai cơ sở nào">Cơ sở thư viện do người quản trị khai.</EmptyState>}
            {data.facilities.map((facility) => <FacilityForm key={`${facility.libraryId}-${year}`} facility={facility} year={year} />)}
            {marks.collections.length === 0
              ? <EmptyState title="Chưa có bộ sưu tập nào">Tạo ở mục Bộ sưu tập, rồi quay lại đánh dấu bộ nội sinh.</EmptyState>
              : <CollectionForm collections={marks.collections} />}
          </>
        )}
      </Frame>
    </Shell>
  );
}
