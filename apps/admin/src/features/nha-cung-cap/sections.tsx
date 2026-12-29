import { Notice, Tabs } from '@unilib/ui';

const PLACES = [
  ['/nha-cung-cap', 'Nhà cung cấp'], ['/nha-cung-cap/quy', 'Quỹ và năm tài chính'], ['/nha-cung-cap/hoa-don', 'Hoá đơn'], ['/nha-cung-cap/don-dat', 'Đơn đặt'],
] as const;

export function Sections({ at, enabled }: { at: (typeof PLACES)[number][0]; enabled: boolean }) {
  return (
    <>
      <Tabs label="Phần" items={PLACES.map(([href, label]) => ({ href, label, current: href === at }))} />
      {!enabled && <Notice>Tính năng chưa bật nên chỉ xem được. Quản trị trường bật ở mục Tính năng.</Notice>}
    </>
  );
}
