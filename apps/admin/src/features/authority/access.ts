import 'server-only';
import { hasRole, me, requireRole } from '../../lib/auth';
import { AUTHORITY_MANAGER } from './types';

/** Trang xem và sửa tên chuẩn: biên mục viên hoặc người quản lý tên kiểm soát. */
export async function requireAuthority(path: string) {
  const user = await me();
  return requireRole(user && hasRole(user, AUTHORITY_MANAGER) ? AUTHORITY_MANAGER : 'cataloger', path);
}

/** Tên dùng chung cả trường: biên mục viên của một cơ sở chỉ xem và thêm. API quyết định, đây chỉ để ẩn nút. */
export const mayEdit = (user: { readonly roles: readonly { role: string; libraryId: string | null }[] }) =>
  user.roles.some(({ role, libraryId }) => role === AUTHORITY_MANAGER || (role === 'cataloger' && libraryId === null));
