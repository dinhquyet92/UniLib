import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

export interface RoleGrant {
  readonly role: string;
  /** null: mọi cơ sở của trường. */
  readonly libraryId: string | null;
}

export interface Principal {
  readonly sub: string;
  readonly app: 'web' | 'admin';
  /** null: khách, đã đăng nhập nhưng chưa khớp mã sinh viên/cán bộ nào. */
  readonly person: { readonly id: string; readonly fullName: string } | null;
  readonly roles: readonly RoleGrant[];
  /** Giây Unix lúc người dùng gõ mật khẩu lần cuối (claim auth_time); null: máy chủ định danh không cho biết. */
  readonly authTime?: number | null;
}

export const PRINCIPAL = Symbol('principal');

/** Chỉ dùng ở endpoint bắt buộc đăng nhập. */
export const CurrentUser = createParamDecorator((_: unknown, context: ExecutionContext): Principal => {
  const principal = context.switchToHttp().getRequest()[PRINCIPAL] as Principal | undefined;
  if (!principal) throw new Error('@CurrentUser() dùng ở endpoint chưa yêu cầu đăng nhập');
  return principal;
});

/** Cho endpoint 'anyone'. null: chưa đăng nhập. */
export const MaybeUser = createParamDecorator(
  (_: unknown, context: ExecutionContext): Principal | null => context.switchToHttp().getRequest()[PRINCIPAL] ?? null,
);
