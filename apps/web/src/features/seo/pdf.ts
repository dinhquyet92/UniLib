import 'server-only';
import { ApiError, callApi } from '../../lib/api';
import { currentHost } from '../../lib/auth';

/**
 * Địa chỉ PDF cho thẻ citation_pdf_url. API chỉ trả khi trạng thái là "open" (khách chưa đăng nhập tải được); embargo, hạn chế,
 * chỉ có thông tin mô tả hoặc có nghĩa vụ cấm tải thì null và trang không phát thẻ này. Không lấy được thì cũng null.
 */
export async function pdfUrlOf(id: string): Promise<string | null> {
  try {
    return (await callApi<{ pdfUrl: string | null }>(await currentHost(), `/v1/seo/instances/${id}`)).pdfUrl;
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) console.error('Không lấy được địa chỉ PDF:', (error as Error).message);
    return null;
  }
}
