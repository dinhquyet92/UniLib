import { Body, Controller, Get, HttpCode, Inject, NotFoundException, Post, UnauthorizedException } from '@nestjs/common';
import { TenantContext } from '../tenancy/tenant-context.js';
import { Access } from './access.js';
import { Accounts } from './accounts.js';
import { OidcSettingsReader } from './oidc-settings.js';
import { CurrentUser, type Principal } from './principal.js';
import { TokenVerifier } from './token-verifier.js';

@Controller('v1')
export class AuthController {
  constructor(
    @Inject(OidcSettingsReader) private readonly settings: OidcSettingsReader,
    @Inject(TokenVerifier) private readonly verifier: TokenVerifier,
    @Inject(Accounts) private readonly accounts: Accounts,
    @Inject(TenantContext) private readonly tenants: TenantContext,
  ) {}

  /** Các ứng dụng Next.js đọc để biết đưa người dùng tới đâu. Toàn thông tin công khai. */
  @Get('auth/config')
  @Access('public')
  async config() {
    const settings = await this.settings.current();
    if (!settings) throw new NotFoundException('Trường chưa cấu hình đăng nhập');
    const { issuer, webClientId, adminClientId, scope, secondFactors } = settings;
    return { tenant: this.tenants.require().slug, issuer, webClientId, adminClientId, scope, secondFactors };
  }

  /** Gọi một lần sau mỗi lần đăng nhập, trước khi mở phiên. */
  @Post('auth/link')
  @HttpCode(200)
  @Access('signed_in')
  async link(@CurrentUser() user: Principal, @Body() body: { idToken?: unknown } | undefined) {
    const settings = await this.settings.current();
    if (!settings || typeof body?.idToken !== 'string') throw new UnauthorizedException();
    const { sub, claims } = await this.verifier.id(body.idToken, settings);
    if (sub !== user.sub) throw new UnauthorizedException();
    const code = claims[settings.codeClaim];
    return { result: await this.accounts.link(sub, typeof code === 'string' ? code.trim() || null : null, { name: claims.name, email: claims.email }) };
  }

  @Get('me')
  @Access('signed_in')
  me(@CurrentUser() { person, roles, app }: Principal) {
    return { kind: person ? 'member' : 'guest', name: person?.fullName ?? null, roles: app === 'admin' ? roles : [] };
  }
}
