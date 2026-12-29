import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { Features } from '../events/public/features.js';

export const FEATURE = 'serials';
export const ROLE = 'serials_clerk';

export const refuse = (code: string, message: string, more: object = {}) => new ConflictException({ code, message, ...more });

/** Cơ sở mà người này làm tạp chí được; null là mọi cơ sở của trường. */
export function scopeOf({ roles }: Principal): string[] | null {
  const grants = roles.filter(({ role }) => role === ROLE);
  if (grants.some(({ libraryId }) => libraryId === null)) return null;
  return grants.map(({ libraryId }) => libraryId as string);
}

export const covers = (user: Principal, libraryId: string) => {
  const scope = scopeOf(user);
  return scope === null || scope.includes(libraryId);
};

export function mustCover(user: Principal, libraryId: string): void {
  if (!covers(user, libraryId)) throw new ForbiddenException('Bạn không phụ trách tạp chí ở cơ sở này');
}

export async function requireOn(features: Features): Promise<void> {
  if (!(await features.isOn(FEATURE))) throw refuse('feature_off', 'Tính năng tạp chí định kỳ đang tắt. Quản trị trường bật ở mục Tính năng.');
}
