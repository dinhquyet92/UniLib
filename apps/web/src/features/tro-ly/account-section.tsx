import type { AccountSectionProps } from '../../lib/account-section';
import { area } from '../../i18n';
import { taiKhoan } from '../../i18n/areas/tai-khoan';
import { myAssistant } from './state';

export const order = 150;

/** Chỉ hiện khi trường đã bật trợ lý AI. Không gọi được API thì bỏ qua, trang tài khoản vẫn phải mở được. */
export default async function AssistantLink({ lang }: AccountSectionProps) {
  try {
    if (!(await myAssistant()).enabled) return null;
  } catch (error) {
    console.error('Không hỏi được trợ lý AI:', (error as Error).message);
    return null;
  }
  const t = area(lang, taiKhoan);
  return <p><a href="/tro-ly">{t.assistantLink}</a>{t.assistantAfter}</p>;
}
