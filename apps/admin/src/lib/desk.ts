import 'server-only';
import { redirect } from 'next/navigation';
import { callApi } from './api';
import { accessToken, currentHost, type Me, me } from './auth';
import type { DeskMode } from './offline/use-offline';

export const DESK_ROLES = ['circulation_desk', 'circulation_manager'];

/** Đầu mỗi trang quầy. Chỉ để hiện đúng trang; API mới quyết định quyền, kể cả phạm vi cơ sở. */
export async function requireDesk(path: string): Promise<{ user: Me; token: string; manager: boolean }> {
  const [user, token] = await Promise.all([me(), accessToken()]);
  if (!user || !token) redirect(`/api/auth/login?ve=${encodeURIComponent(path)}`);
  if (!user.roles.some(({ role }) => DESK_ROLES.includes(role))) redirect('/');
  return { user, token, manager: user.roles.some(({ role }) => role === 'circulation_manager') };
}

/** Cờ mất mạng của trường và người đang đăng nhập, cho hàng đợi ở trình duyệt (docs/dac-ta/offline-desk.md). */
export async function deskMode({ name }: Me, token: string): Promise<DeskMode> {
  const { enabled, staffId } = await callApi<{ enabled: boolean; staffId: string }>(await currentHost(), '/v1/circulation/offline', { token });
  return { enabled, staff: { id: staffId, name: name ?? 'Thủ thư' } };
}
