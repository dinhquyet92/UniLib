'use client';
import { type FormEvent, useRef, useState } from 'react';

/**
 * Ô quét: đầu đọc mã vạch gõ rồi nhấn Enter. Sau mỗi lần quét ô được xoá và giữ tiêu điểm.
 * Quét nhanh hơn máy chủ trả lời thì xếp hàng, xử lý lần lượt, không bỏ sót cuốn nào.
 */
export function ScanBox({ id, label, inputRef, onScan }: { id: string; label: string; inputRef?: React.RefObject<HTMLInputElement | null>; onScan: (code: string) => Promise<void> }) {
  const [value, setValue] = useState('');
  const own = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? own;
  const queue = useRef(Promise.resolve());
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const code = value.trim();
    if (!code) return;
    setValue('');
    ref.current?.focus();
    queue.current = queue.current.then(() => onScan(code)).catch(console.error);
  };
  return (
    <form className="scan" onSubmit={submit}>
      <label htmlFor={id}>{label}</label>
      <div className="with-button">
        <input id={id} ref={ref} autoFocus autoComplete="off" maxLength={64} value={value} onChange={(e) => setValue(e.target.value)} placeholder="Mã vạch" />
        <button type="submit" className="main">Ghi nhận</button>
      </div>
    </form>
  );
}
