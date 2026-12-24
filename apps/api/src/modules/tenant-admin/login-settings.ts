import { createHash } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit, invalid } from '../catalog/public.js';

/** Cấu hình đăng nhập của trường như màn hình thấy (docs/04, mục 4.2). Không có bí mật nào ở đây. */
export interface LoginView {
  readonly issuer: string;
  readonly webClientId: string;
  readonly adminClientId: string;
  readonly codeClaim: string;
  readonly scope: string;
  readonly secondFactors: string[];
  /** Băm của cấu hình đang lưu; gửi lại khi lưu để không đè lên thay đổi của người khác. */
  readonly version: string;
}

type Config = Record<string, unknown>;
const NAME = /^[\w.:/-]{1,200}$/;
/** Không phụ thuộc thứ tự khoá: jsonb trả khoá theo thứ tự riêng của nó. */
const versionOf = (config: Config) =>
  createHash('sha256').update(JSON.stringify(Object.keys(config).sort().map((key) => [key, config[key]]))).digest('hex').slice(0, 16);

/**
 * Quản trị trường xem và sửa dòng 'oidc' của trường mình, qua hàm hẹp tenancy.set_login_config (docs/18, mục 18.4).
 * Đổi máy chủ định danh, mã ứng dụng hay bước hai thì mọi người đăng nhập lại, sai thì không ai vào được, nên phải xác nhận.
 */
export class LoginSettings {
  constructor(
    private readonly db: Database,
    private readonly allowHttp: boolean,
  ) {}

  view(): Promise<LoginView> {
    return this.db.transaction(async (tx) => this.present(await this.current(tx)));
  }

  save(input: Record<string, unknown>, by: string): Promise<LoginView & { changed: string[] }> {
    const errors: Record<string, string> = {};
    const text = (key: string, label: string) => {
      const value = typeof input[key] === 'string' ? (input[key] as string).trim() : '';
      if (!value) errors[key] = `Hãy nhập ${label}`;
      else if (!NAME.test(value)) errors[key] = `${label[0]!.toUpperCase()}${label.slice(1)} chỉ gồm chữ không dấu, số và . _ - : /`;
      return value;
    };
    const issuer = typeof input.issuer === 'string' ? input.issuer.trim() : '';
    try {
      const url = new URL(issuer);
      if (url.protocol !== 'https:' && !(this.allowHttp && url.protocol === 'http:')) errors.issuer = 'Địa chỉ máy chủ định danh phải bắt đầu bằng https://';
      else if (url.search || url.hash || url.username || url.password) errors.issuer = 'Địa chỉ máy chủ định danh không có ?, # hay tên đăng nhập';
    } catch {
      errors.issuer = 'Hãy nhập địa chỉ máy chủ định danh, ví dụ https://dangnhap.truong.edu.vn/oauth2/token';
    }
    const webClientId = text('webClientId', 'mã ứng dụng của cổng bạn đọc');
    const adminClientId = text('adminClientId', 'mã ứng dụng của phần quản trị');
    const codeClaim = text('codeClaim', 'tên claim chứa mã sinh viên');
    const scope = typeof input.scope === 'string' ? input.scope.trim().split(/\s+/).filter(Boolean) : [];
    if (!scope.includes('openid')) errors.scope = 'Scope phải có openid';
    else if (scope.length > 20 || !scope.every((word) => NAME.test(word))) errors.scope = 'Scope là các từ cách nhau bởi dấu cách';
    const secondFactors = Array.isArray(input.secondFactors) ? [...new Set(input.secondFactors.map((v) => String(v).trim()).filter(Boolean))] : [];
    if (!secondFactors.length) errors.secondFactors = 'Hãy nhập ít nhất một giá trị amr của bước xác thực thứ hai. Để trống thì không ai vào được phần quản trị';
    else if (secondFactors.length > 10 || !secondFactors.every((v) => NAME.test(v))) errors.secondFactors = 'Mỗi dòng một giá trị amr, chỉ gồm chữ không dấu, số và . _ - : /';
    if (Object.keys(errors).length) throw invalid(errors);

    const next: Config = {
      issuer, web_client_id: webClientId, admin_client_id: adminClientId, code_claim: codeClaim,
      scope: scope.join(' '), second_factors: secondFactors,
    };
    return this.db.transaction(async (tx) => {
      const before = await this.current(tx);
      if (input.version !== versionOf(before)) {
        throw new ConflictException({ code: 'stale', message: 'Người khác vừa sửa cấu hình đăng nhập. Hãy tải lại trang để xem bản mới rồi sửa lại.' });
      }
      const changed = Object.keys(next).filter((key) => JSON.stringify(next[key]) !== JSON.stringify(before[key] ?? (key === 'scope' ? 'openid profile email' : undefined)));
      const risky = changed.filter((key) => ['issuer', 'web_client_id', 'admin_client_id', 'second_factors'].includes(key));
      if (risky.length && input.confirmed !== true) {
        throw invalid({ confirmed: 'Thay đổi này buộc mọi người đăng nhập lại và nếu sai thì không ai vào được. Hãy đánh dấu đã thử trên máy chủ định danh của trường' });
      }
      if (!changed.length) return { ...this.present(before), changed };
      await tx.query(sql`SELECT tenancy.set_login_config(${JSON.stringify(before)}::jsonb, ${JSON.stringify(next)}::jsonb)`);
      await audit(tx, by, 'tenancy.login.updated', 'oidc', { changed, before, after: next });
      return { ...this.present(next), changed };
    });
  }

  private async current(tx: Tx): Promise<Config> {
    const [row] = await tx.query<{ config: Config }>(sql`SELECT config FROM tenancy.my_integration WHERE kind = 'oidc'`);
    if (!row) throw new NotFoundException('Trường chưa cấu hình đăng nhập');
    return row.config;
  }

  private present(config: Config): LoginView {
    const text = (key: string) => (typeof config[key] === 'string' ? (config[key] as string) : '');
    return {
      issuer: text('issuer'), webClientId: text('web_client_id'), adminClientId: text('admin_client_id'), codeClaim: text('code_claim'),
      scope: text('scope') || 'openid profile email',
      secondFactors: Array.isArray(config.second_factors) ? config.second_factors.map(String) : [],
      version: versionOf(config),
    };
  }
}
