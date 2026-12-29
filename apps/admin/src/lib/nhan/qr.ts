/**
 * Mã QR (Model 2, mức sửa lỗi M, kiểu gọn nhất trong số chữ số, chữ-số hoa, byte) bằng gói `qrcode-generator` (MIT, ~40 KB, không phụ thuộc gì).
 * Chỉ mượn phần dựng ma trận; hình vẽ do ta tự làm để không chèn HTML lạ vào trang.
 */
import qrcode from 'qrcode-generator';

/** Ma trận ô: true là ô đen. Số cạnh = 17 + 4 × phiên bản. */
export function qrMatrix(text: string): boolean[][] {
  if (!text) throw new Error('Nội dung QR trống');
  const qr = qrcode(0, 'M');
  // Một kiểu cho cả chuỗi, chọn kiểu gọn nhất: chữ số, chữ hoa kèm ký hiệu, hay byte.
  qr.addData(text, /^\d+$/.test(text) ? 'Numeric' : /^[0-9A-Z $%*+\-./:]+$/.test(text) ? 'Alphanumeric' : 'Byte');
  qr.make();
  const size = qr.getModuleCount();
  return Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, col) => qr.isDark(row, col)));
}

/** Một đường vẽ cho cả mã (mỗi ô đen một hình vuông 1×1), cùng cạnh ma trận. */
export function qrPath(matrix: boolean[][]): string {
  let path = '';
  matrix.forEach((cells, y) => {
    for (let x = 0; x < cells.length; x++) {
      if (!cells[x]) continue;
      let end = x;
      while (cells[end + 1]) end++;
      path += `M${x} ${y}h${end - x + 1}v1h-${end - x + 1}z`;
      x = end;
    }
  });
  return path;
}

/** Dạng chữ của ma trận ('1' ô đen), mỗi hàng một dòng; dùng để so với vector tham chiếu. */
export const qrRows = (matrix: boolean[][]): string[] => matrix.map((cells) => cells.map((dark) => (dark ? '1' : '0')).join(''));
