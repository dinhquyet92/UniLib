import 'server-only';
import { headers } from 'next/headers';

/**
 * Chuỗi X-Forwarded-For của yêu cầu đang xử lý, để API biết IP thật của bạn đọc (hạn mức, audit, tài liệu chỉ đọc tại thư viện).
 * Ngoài phạm vi yêu cầu (lúc build) thì không có. API chỉ tin chuỗi này khi người gửi nằm trong TRUSTED_PROXIES.
 */
export async function incomingForwardedFor(): Promise<string | undefined> {
  try {
    return (await headers()).get('x-forwarded-for') ?? undefined;
  } catch {
    return undefined;
  }
}
