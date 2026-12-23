'use client';
import { useEffect } from 'react';

/** Chọn bộ lọc là áp dụng luôn. Không có JavaScript thì trang hiện nút "Áp dụng". */
export function AutoSubmit({ form }: { form: string }) {
  useEffect(() => {
    const onChange = ({ target }: Event) => {
      if ((target instanceof HTMLInputElement && target.type === 'checkbox') || target instanceof HTMLSelectElement) {
        if (target.form?.id === form) target.form.requestSubmit();
      }
    };
    document.addEventListener('change', onChange);
    return () => document.removeEventListener('change', onChange);
  }, [form]);
  return null;
}
