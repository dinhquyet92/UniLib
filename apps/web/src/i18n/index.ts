/**
 * Hai ngôn ngữ của cổng bạn đọc (docs/dac-ta/giao-dien-thong-nhat.md, mục 7). Dùng được ở cả máy chủ và trình duyệt.
 * Chuỗi nằm ở ./vi.ts và ./en.ts; en.ts phải đủ đúng các khoá của vi.ts (TypeScript kiểm).
 */
import { en } from './en';
import { type Dict, vi } from './vi';

export type Lang = 'vi' | 'en';
export const LANGS: readonly Lang[] = ['vi', 'en'];
export const DEFAULT_LANG: Lang = 'vi';
export const LANG_COOKIE = 'ul-lang';

export const isLang = (value: unknown): value is Lang => value === 'vi' || value === 'en';
export const dict = (lang: Lang): Dict => (lang === 'en' ? en : vi);
export const otherLang = (lang: Lang): Lang => (lang === 'vi' ? 'en' : 'vi');
/** Mã vùng cho Intl: ngày, số theo ngôn ngữ giao diện. */
export const locale = (lang: Lang) => (lang === 'en' ? 'en-GB' : 'vi');
/** Giá trị song ngữ của biên mục ({ vi, en }): lấy theo ngôn ngữ, thiếu thì rơi về tiếng Việt. */
export const pick = (values: Record<string, string> | null | undefined, lang: Lang): string | undefined => values?.[lang] || values?.vi || undefined;

/**
 * Chuỗi theo khu vực (trình đọc, tài khoản, đặt phòng...), mỗi khu vực một tệp ở i18n/areas/<tên>.ts để các nhánh không
 * sửa chung vi.ts. `defineArea(vi, en)` bắt bản Anh phải đủ đúng các khoá của bản Việt (cùng kiểu).
 * Dùng: `const t = area(lang, readerText)` ở máy chủ, hoặc truyền `lang` xuống component ở trình duyệt.
 */
export const defineArea = <T extends Record<string, unknown>>(viText: T, enText: T): Readonly<Record<Lang, T>> => ({ vi: viText, en: enText });
export const area = <T>(lang: Lang, text: Readonly<Record<Lang, T>>): T => text[lang];
