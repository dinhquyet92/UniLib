import { isLang, LANG_COOKIE } from '../../../i18n';

/** Các trang có bản theo ngôn ngữ; chuyển ngôn ngữ thì đổi tiền tố, các trang khác giữ nguyên địa chỉ. */
const LOCALIZED = /^\/(?:vi|en)(\/(?:tim-kiem|tai-lieu)(?:[/?].*)?)$/;

/** Đặt ngôn ngữ giao diện (cookie) rồi quay lại trang cũ. `back` chỉ nhận đường dẫn cùng miền. */
export function GET(request: Request) {
  const url = new URL(request.url);
  const to = url.searchParams.get('to');
  const back = url.searchParams.get('back') ?? '/';
  const safe = back.startsWith('/') && !back.startsWith('//') && !back.includes('\\') ? back : '/';
  // Location tương đối: sau proxy ngược, request.url không phải địa chỉ mà trình duyệt đang dùng.
  if (!isLang(to)) return new Response(null, { status: 303, headers: { Location: safe } });
  const swapped = safe.replace(LOCALIZED, (_, rest: string) => `/${to}${rest}`);
  const cookie = `${LANG_COOKIE}=${to}; Path=/; Max-Age=31536000; SameSite=Lax`;
  return new Response(null, { status: 303, headers: { Location: swapped, 'Set-Cookie': cookie } });
}
