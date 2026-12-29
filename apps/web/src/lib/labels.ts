import type { Online } from './catalog';
import { dict, type Lang } from '../i18n';

export const kindLabel = (kind: string, lang: Lang = 'vi') => dict(lang).kinds[kind] ?? dict(lang).kinds.unknown!;
/** Nhóm lọc theo tiếng Việt; bài thử loại tài liệu (apps/api/test/kinds.test.ts) so khoá của nó. */
export const KIND_GROUPS: Record<string, string> = dict('vi').kindGroups;
export const kindGroupLabel = (key: string, lang: Lang = 'vi') => dict(lang).kindGroups[key] ?? key;
export const onlineLabel = (online: Online, lang: Lang = 'vi') => dict(lang).online[online] ?? online;

const names: Partial<Record<Lang, Intl.DisplayNames>> = {};
export function languageLabel(code: string, lang: Lang = 'vi'): string {
  try {
    names[lang] ??= new Intl.DisplayNames(lang, { type: 'language' });
    const name = names[lang]?.of(code) ?? code;
    return name.charAt(0).toUpperCase() + name.slice(1);
  } catch {
    return code;
  }
}

export function documentPath(id: string, title: string, lang: Lang = 'vi'): string {
  const slug = title
    .normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('đ', 'd')
    .replace(/[^a-z0-9]+/g, '-').slice(0, 80).replace(/^-+|-+$/g, '');
  return `/${lang}/tai-lieu/${id}${slug && `/${slug}`}`;
}
