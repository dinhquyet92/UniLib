import { defineArea } from '../index';

/** Mẫu một khu vực. Chuỗi có tham số thì là hàm. Khu vực thật đặt tên theo tính năng: reader.ts, tai-khoan.ts... */
export const mau = defineArea(
  { title: 'Tiêu đề', count: (n: number) => `${n} mục` },
  { title: 'Title', count: (n: number) => `${n} items` },
);
