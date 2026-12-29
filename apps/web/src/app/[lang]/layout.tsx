import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { isLang } from '../../i18n';

/**
 * Ngôn ngữ lạ thì 404 ở đây, trước các `loading.tsx` bên dưới: loading.tsx làm Next gửi mã 200 trước khi trang chạy,
 * nên trang con không tự gọi notFound() được (scripts/kiem-giao-dien.mjs kiểm).
 */
export default async function LanguageLayout({ children, params }: { children: ReactNode; params: Promise<{ lang: string }> }) {
  if (!isLang((await params).lang)) notFound();
  return children;
}
