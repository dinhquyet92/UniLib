import { SetMetadata } from '@nestjs/common';
import type { MachineScope } from './machine-token.js';

/**
 * Ai gọi được endpoint. Mọi endpoint phải khai báo; thiếu thì API không khởi động.
 * - 'public': ai cũng gọi được, không đọc token.
 * - 'anyone': ai cũng gọi được, có token thì biết là ai. Token sai vẫn bị từ chối.
 * - 'gateway': chỉ media-gateway, bằng khoá riêng.
 * - 'signed_in': đã đăng nhập, kể cả khách chưa nối với hồ sơ nào của trường.
 * - 'member': đã nối với hồ sơ đang hoạt động (sinh viên, giảng viên, cán bộ).
 * - { roles }: có một trong các vai trò, và đang dùng ứng dụng quản trị.
 * - { machine }: chỉ hệ thống khác gọi bằng token máy có scope đó (docs/dac-ta/sis.md). Người không gọi được, và ngược lại.
 */
export type AccessRule =
  | 'public' | 'anyone' | 'gateway' | 'signed_in' | 'member'
  | { readonly roles: readonly [string, ...string[]] }
  | { readonly machine: MachineScope };

export const ACCESS_RULE = 'unilib:access';
export const Access = (rule: AccessRule) => SetMetadata(ACCESS_RULE, rule);

export const RECENT_AUTH = 'unilib:recent-auth';
/**
 * Thao tác nhạy cảm: người dùng phải đăng nhập lại trong 15 phút gần đây (claim `auth_time`). Chỉ có hiệu lực khi `STEP_UP=on`
 * (docs/dac-ta/api-cong-khai.md, mục 3.9); chưa xác minh WSO2 có đưa `auth_time` vào access token nên mặc định tắt.
 */
export const RecentAuth = () => SetMetadata(RECENT_AUTH, true);
export const RECENT_AUTH_SECONDS = 15 * 60;
