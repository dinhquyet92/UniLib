'use client';
import { usePathname } from 'next/navigation';
import { DEFAULT_LANG, isLang, type Lang } from './index';

/** Ngôn ngữ cho component trình duyệt không được truyền `lang`: lấy từ tiền tố đường dẫn (/vi, /en). */
export function useLang(given?: Lang): Lang {
  const first = usePathname()?.split('/')[1];
  return given ?? (isLang(first) ? first : DEFAULT_LANG);
}
