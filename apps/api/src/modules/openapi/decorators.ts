import { SetMetadata } from '@nestjs/common';

/** JSON Schema (2020-12) viết tay cho từng phản hồi, không suy ra từ kiểu TypeScript. */
export type Schema = Readonly<Record<string, unknown>>;

export interface PublicApiSpec {
  readonly summary: string;
  readonly description?: string;
  /** Nhóm hiện trong tài liệu. */
  readonly tag: string;
  /** none: ai cũng gọi được; optional: có token thì thấy thêm; bearer: bắt buộc token (và scope nếu có). */
  readonly auth?: 'none' | 'optional' | 'bearer';
  readonly scopes?: readonly string[];
  /** Mô tả tham số trong đường dẫn; tham số không khai mặc định là chuỗi. Khoá phải trùng `:tên` trên đường dẫn. */
  readonly params?: Readonly<Record<string, { readonly description?: string; readonly schema?: Schema }>>;
  readonly query?: Readonly<Record<string, { readonly description?: string; readonly schema?: Schema; readonly required?: boolean }>>;
  readonly body?: Schema;
  /** Mã trạng thái thành công, mặc định 200. */
  readonly success?: number;
  readonly response?: { readonly description: string; readonly schema?: Schema; readonly contentType?: string };
  /** Mã lỗi thêm ngoài `default` (RFC 9457) và phần chung. */
  readonly errors?: readonly number[];
}

export const PUBLIC_API = Symbol('unilib:public-api');
export const DEPRECATED = Symbol('unilib:deprecated');

/**
 * Chỉ tuyến gắn decorator này mới vào bản OpenAPI công khai (docs/dac-ta/api-cong-khai.md, mục 3.3).
 * Không gắn thì tuyến vẫn chạy, chỉ không được cam kết với bên ngoài.
 */
export const PublicApi = (spec: PublicApiSpec): MethodDecorator => SetMetadata(PUBLIC_API, spec);

export interface DeprecatedSpec {
  /** Ngày bắt đầu coi là lỗi thời, YYYY-MM-DD. */
  readonly since: string;
  /** Ngày ngừng hẳn, YYYY-MM-DD, cách `since` ít nhất 12 tháng. */
  readonly sunset: string;
  /** Địa chỉ tài liệu hướng dẫn chuyển sang bản mới. */
  readonly link: string;
}

/** Đặt `Deprecation`, `Sunset`, `Link` (RFC 9745, RFC 8594) và `deprecated: true` trong spec. */
export const Deprecated = (spec: DeprecatedSpec): MethodDecorator => SetMetadata(DEPRECATED, spec);
