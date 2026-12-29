import { createHash, timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { TenantContext } from '../tenancy/tenant-context.js';
import { ACCESS_RULE, type AccessRule, RECENT_AUTH, RECENT_AUTH_SECONDS } from './access.js';
import type { Accounts } from './accounts.js';
import { MACHINE, type MachineClients } from './machine-token.js';
import type { OidcSettingsReader } from './oidc-settings.js';
import { PRINCIPAL, type Principal } from './principal.js';
import type { TokenVerifier } from './token-verifier.js';

/** Chốt chặn cho mọi endpoint. Không khai báo quyền thì từ chối. */
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly settings: OidcSettingsReader,
    private readonly verifier: TokenVerifier,
    private readonly accounts: Accounts,
    private readonly tenants: TenantContext,
    private readonly machines: MachineClients,
    private readonly gatewayKey: string | null,
    private readonly stepUp = false,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_RULE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (rule === 'public') return true;
    if (!rule) throw new ForbiddenException();

    const request = context.switchToHttp().getRequest();
    if (rule === 'gateway') {
      const given = String(request.headers.authorization ?? '');
      if (!this.gatewayKey || !same(given, `Bearer ${this.gatewayKey}`)) throw new ForbiddenException();
      return true;
    }
    if (rule === 'anyone' && request.headers.authorization === undefined) return true;
    const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(request.headers.authorization ?? '')?.[1];
    if (!token) throw new UnauthorizedException();
    const settings = await this.settings.current();
    if (!settings) throw new ServiceUnavailableException('Trường chưa cấu hình đăng nhập');

    if (typeof rule === 'object' && 'machine' in rule) {
      const { clientId, scopes } = await this.verifier.machine(token, settings);
      const machine = await this.machines.find(clientId);
      if (machine) request[MACHINE] = machine; // đặt sớm để bộ ghi 403 biết máy nào bị chặn
      if (!machine?.scopes.includes(rule.machine) || !scopes.includes(rule.machine)) throw new ForbiddenException();
      request[MACHINE] = machine;
      return true;
    }

    const { sub, clientId, claims } = await this.verifier.access(token, settings);
    const account = await this.accounts.find(sub);
    if (account.state === 'blocked') throw new ForbiddenException('Tài khoản đã ngừng hoạt động');

    const principal: Principal = {
      sub,
      app: clientId === settings.adminClientId ? 'admin' : 'web',
      person: account.state === 'member' ? { id: account.id, fullName: account.fullName } : null,
      roles: account.state === 'member' ? account.roles : [],
      authTime: typeof claims.auth_time === 'number' ? claims.auth_time : null,
    };
    request[PRINCIPAL] = principal; // đặt sớm để bộ ghi 403 biết ai bị chặn (modules/audit)
    if (rule !== 'signed_in' && rule !== 'anyone' && !principal.person) throw new ForbiddenException();
    if (typeof rule === 'object') {
      const allowed = principal.app === 'admin' && principal.roles.some(({ role }) => rule.roles.includes(role));
      if (!allowed) throw new ForbiddenException();
    }
    if (this.stepUp && this.reflector.getAllAndOverride<boolean | undefined>(RECENT_AUTH, [context.getHandler(), context.getClass()])) {
      const age = principal.authTime == null ? Infinity : Date.now() / 1000 - principal.authTime;
      if (age > RECENT_AUTH_SECONDS) throw new UnauthorizedException({ code: 'reauth_required', message: 'Cần đăng nhập lại để làm việc này' });
    }
    if (principal.person) this.tenants.signIn(principal.person.id);
    return true;
  }
}

/** So hai chuỗi trong thời gian không phụ thuộc nội dung. */
function same(a: string, b: string): boolean {
  const digest = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(a), digest(b));
}
