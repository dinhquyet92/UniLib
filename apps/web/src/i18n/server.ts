import 'server-only';
import { headers } from 'next/headers';
import { DEFAULT_LANG, dict, isLang, type Lang } from './index';

/** Ngôn ngữ của yêu cầu hiện tại: proxy.ts đặt từ tiền tố đường dẫn, rồi cookie. */
export async function getLang(): Promise<Lang> {
  const value = (await headers()).get('x-lang');
  return isLang(value) ? value : DEFAULT_LANG;
}

export async function getDict() {
  return dict(await getLang());
}
