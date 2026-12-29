import { Notice, PageHead, Tabs } from '@unilib/ui';
import type { ReactNode } from 'react';
import { PATH } from './types';

const TABS = [['', 'Báo cáo'], ['/co-so', 'Cơ sở và nội sinh'], ['/nguong', 'Ngưỡng']] as const;

/** Đầu trang và ba phần của báo cáo thư viện. `children` null: tính năng chưa bật. */
export function Frame({ at, year, title, lead, actions, children }: { at: (typeof TABS)[number][0]; year: number; title: string; lead?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="ul-page">
      <PageHead title={title} crumbs={[{ label: 'Báo cáo' }, ...(at ? [{ label: 'Báo cáo thư viện', href: PATH }] : []), { label: title }]} lead={lead} actions={children ? actions : undefined} />
      <Tabs label="Phần của báo cáo" items={TABS.map(([path, label]) => ({ label, href: `${PATH}${path}?nam=${year}`, current: path === at }))} />
      <div className="ul-content">{children ?? <NotEnabled />}</div>
    </div>
  );
}
export const NotEnabled = () => <Notice tone="info">Tính năng chưa bật cho trường này. Quản trị trường bật ở mục Tính năng.</Notice>;

export function YearPicker({ action, year, last }: { action: string; year: number; last: number }) {
  return (
    <form method="get" action={action} className="row-buttons">
      <label>Năm <select name="nam" defaultValue={year}>{Array.from({ length: 6 }, (_, i) => last - i).map((y) => <option key={y} value={y}>{y}</option>)}{year < last - 5 && <option value={year}>{year}</option>}</select></label>
      <button type="submit">Xem</button>
    </form>
  );
}
