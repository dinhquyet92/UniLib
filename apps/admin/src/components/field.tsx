import type { ReactNode } from 'react';

/** Nhãn, ghi chú và lỗi của một ô nhập, nối với ô bằng aria để trình đọc màn hình đọc cùng lúc. */
export function Field({ id, label, hint, error, children }: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  children: (aria: { id: string; 'aria-invalid': true | undefined; 'aria-describedby': string | undefined }) => ReactNode;
}) {
  const describedBy = [error && `${id}-loi`, hint && `${id}-y`].filter(Boolean).join(' ') || undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': describedBy })}
      {error && <p className="error" id={`${id}-loi`}>{error}</p>}
      {hint && <p className="hint" id={`${id}-y`}>{hint}</p>}
    </div>
  );
}

export function Options({ from, current }: { from: Record<string, string>; current?: string }) {
  return (
    <>
      {Object.entries(from).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      {current && !(current in from) && <option value={current}>{current}</option>}
    </>
  );
}
