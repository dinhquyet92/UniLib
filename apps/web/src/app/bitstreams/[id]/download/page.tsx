import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { accessToken } from '../../../../lib/auth';
import { getLang } from '../../../../i18n/server';
import { readingObject } from '../../../../lib/reading-api';

export const metadata: Metadata = { robots: { index: false } };

/**
 * Nơi LMS đưa sinh viên tới khi bấm một tệp hạn chế. Xét quyền lại mỗi lần, không trả nội dung ở đây:
 * tệp mở thì nhận tệp ngay, chưa đăng nhập thì đi đăng nhập rồi quay lại, còn lại vào trình đọc. Trình đọc tự
 * nói lý do nếu vẫn chưa đọc được.
 */
export default async function DownloadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const object = await readingObject(id);
  if (!object) notFound();
  if (object.openUrl) redirect(object.openUrl);
  // Đã đăng nhập mà vẫn bị đòi đăng nhập là hồ sơ bị khoá: không gửi đi đăng nhập lần nữa, kẻo lặp mãi.
  if (object.reason === 'sign_in' && !(await accessToken())) redirect(`/api/auth/login?ve=${encodeURIComponent(`/bitstreams/${id}/download`)}`);
  redirect(`/${await getLang()}/doc/${id}`);
}
