import { ForbiddenException, HttpException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import type { FieldErrors } from './record-form.js';

/** Lỗi nhập liệu, kèm tên mục để biểu mẫu chỉ đúng chỗ sai. */
export const invalid = (fields: FieldErrors) => new HttpException({ code: 'invalid', message: 'Có mục chưa đúng', fields }, 422);

export const actorOf = ({ person }: Principal): string => {
  if (!person) throw new ForbiddenException();
  return person.id;
};
