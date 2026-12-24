import 'server-only';
import { redirect } from 'next/navigation';
import { accessToken, type Me, me } from './auth';

export const RESERVES_ROLE = 'course_reserves';

/** Gọi ở đầu mỗi trang học liệu. Chỉ để hiện đúng trang; API mới là nơi quyết định quyền. */
export async function requireReserves(path: string): Promise<{ user: Me; token: string }> {
  const [user, token] = await Promise.all([me(), accessToken()]);
  if (!user || !token) redirect(`/api/auth/login?ve=${encodeURIComponent(path)}`);
  if (!user.roles.some(({ role }) => role === RESERVES_ROLE)) redirect('/');
  return { user, token };
}
