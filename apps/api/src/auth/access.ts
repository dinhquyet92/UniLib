import { SetMetadata } from '@nestjs/common';

/**
 * Ai gọi được endpoint. Mọi endpoint phải khai báo; thiếu thì API không khởi động.
 * - 'public': ai cũng gọi được, không đọc token.
 * - 'anyone': ai cũng gọi được, có token thì biết là ai. Token sai vẫn bị từ chối.
 * - 'gateway': chỉ media-gateway, bằng khoá riêng.
 * - 'signed_in': đã đăng nhập, kể cả khách chưa nối với hồ sơ nào của trường.
 * - 'member': đã nối với hồ sơ đang hoạt động (sinh viên, giảng viên, cán bộ).
 * - { roles }: có một trong các vai trò, và đang dùng ứng dụng quản trị.
 */
export type AccessRule = 'public' | 'anyone' | 'gateway' | 'signed_in' | 'member' | { readonly roles: readonly [string, ...string[]] };

export const ACCESS_RULE = 'unilib:access';
export const Access = (rule: AccessRule) => SetMetadata(ACCESS_RULE, rule);
