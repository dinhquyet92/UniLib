import { Tabs } from '@unilib/ui';
import { PATH } from './types';

export const Sections = ({ at }: { at: 'goi' | 'nop' }) => (
  <Tabs label="Phần" items={[{ label: 'Gói gửi', href: PATH, current: at === 'goi' }, { label: 'Nộp luận án', href: `${PATH}/luan-an`, current: at === 'nop' }]} />
);
