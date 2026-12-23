/**
 * Đọc header Range của HTTP. null: không có hoặc không theo đơn vị byte. 'invalid': nằm
 * ngoài tệp, hoặc xin nhiều dải một lúc (không hỗ trợ). Kết quả tính cả hai đầu.
 */
export function parseRange(header: string | undefined, size: number): readonly [number, number] | 'invalid' | null {
  if (!header || !/^bytes=/i.test(header)) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.replaceAll(' ', ''));
  if (!match || (!match[1] && !match[2])) return 'invalid';
  const [first, last] = [match[1], match[2]];
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1;
  return start > end || start >= size ? 'invalid' : [start, end];
}
