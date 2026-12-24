import type { Type } from '@nestjs/common';
import type { RoleInfo } from './auth/public.js';

/**
 * Thứ mỗi thư mục trong modules/ tự khai ở manifest.ts. scripts/gen-registry.mjs gom lại thành modules.generated.ts,
 * nên thêm module là thêm thư mục, không sửa tệp nào đã có (docs/quy-trinh-song-song.md).
 */
export interface Manifest {
  /** Module Nest để nạp vào ứng dụng. */
  readonly default: Type;
  /** Vai trò mà module này dùng ở @Access, để quản trị trường cấp được. */
  readonly roles?: Readonly<Record<string, RoleInfo>>;
}
