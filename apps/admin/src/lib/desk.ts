import 'server-only';
import { redirect } from 'next/navigation';
import { accessToken, type Me, me } from './auth';

export const DESK_ROLES = ['circulation_desk', 'circulation_manager'];

/** Đầu mỗi trang quầy. Chỉ để hiện đúng trang; API mới quyết định quyền, kể cả phạm vi cơ sở. */
export async function requireDesk(path: string): Promise<{ user: Me; token: string; manager: boolean }> {
  const [user, token] = await Promise.all([me(), accessToken()]);
  if (!user || !token) redirect(`/api/auth/login?ve=${encodeURIComponent(path)}`);
  if (!user.roles.some(({ role }) => DESK_ROLES.includes(role))) redirect('/');
  return { user, token, manager: user.roles.some(({ role }) => role === 'circulation_manager') };
}
