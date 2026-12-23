import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createRemoteJWKSet, customFetch, errors, type JWTPayload, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { Backoff } from './backoff.js';
import type { OidcSettings } from './oidc-settings.js';

const ALGORITHMS = ['RS256', 'PS256', 'ES256']; // không bao giờ nhận HS256 hay none

export interface VerifiedToken {
  readonly sub: string;
  readonly clientId: string;
  readonly claims: JWTPayload;
}

/** Kiểm token theo đúng nhà cung cấp và ứng dụng của trường đang phục vụ. */
export class TokenVerifier {
  private readonly keys = new Map<string, Promise<JWTVerifyGetKey>>();

  constructor(
    private readonly allowHttp: boolean,
    private readonly backoff = new Backoff(),
  ) {}

  /** Token truy cập theo RFC 9068. Kiểu at+jwt là thứ phân biệt nó với ID token. */
  access(token: string, settings: OidcSettings): Promise<VerifiedToken> {
    return this.verify(token, settings, 'at+jwt');
  }

  async id(token: string, settings: OidcSettings): Promise<VerifiedToken> {
    const verified = await this.verify(token, settings, null);
    const { claims } = verified;
    // Đừng nhận nhầm access token hoặc logout token, vốn cùng khoá ký và cùng aud.
    if (claims.events !== undefined || claims.scope !== undefined) throw new UnauthorizedException();
    return verified;
  }

  private async verify(token: string, settings: OidcSettings, typ: string | null): Promise<VerifiedToken> {
    const audience = [settings.webClientId, settings.adminClientId].filter((id) => id !== null);
    const keys = await this.keysOf(settings.issuer);
    let claims: JWTPayload;
    try {
      ({ payload: claims } = await jwtVerify(token, keys, {
        issuer: settings.issuer,
        audience,
        algorithms: ALGORITHMS,
        requiredClaims: ['sub', 'exp', 'iat'],
        clockTolerance: 5,
        ...(typ && { typ }),
      }));
    } catch (error) {
      const unreachable =
        !(error instanceof errors.JOSEError) || // lỗi mạng
        error instanceof errors.JWKSTimeout ||
        error.code === 'ERR_JOSE_GENERIC'; // máy chủ khoá trả về mã khác 200
      if (unreachable) {
        throw new ServiceUnavailableException('Không đọc được khoá của máy chủ định danh', { cause: error });
      }
      throw new UnauthorizedException();
    }
    const clientId = claims.azp ?? claims.client_id ?? claims.aud;
    if (typeof clientId !== 'string' || !audience.includes(clientId)) throw new UnauthorizedException();
    return { sub: claims.sub as string, clientId, claims };
  }

  private keysOf(issuer: string): Promise<JWTVerifyGetKey> {
    let keys = this.keys.get(issuer);
    if (!keys) {
      keys = this.discover(issuer);
      this.keys.set(issuer, keys);
      keys.catch(() => this.keys.delete(issuer)); // lần sau thử lại
    }
    return keys;
  }

  private async discover(issuer: string): Promise<JWTVerifyGetKey> {
    try {
      return await this.backoff.run(issuer, () => this.load(issuer));
    } catch (error) {
      throw new ServiceUnavailableException('Không liên lạc được máy chủ định danh', { cause: error });
    }
  }

  private async load(issuer: string): Promise<JWTVerifyGetKey> {
    const response = await fetch(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, {
      signal: AbortSignal.timeout(5_000),
      redirect: 'error',
    });
    const metadata = (await response.json()) as { issuer?: string; jwks_uri?: string };
    if (metadata.issuer !== issuer) throw new Error('issuer trong tài liệu khám phá không khớp cấu hình');
    const jwksUri = new URL(metadata.jwks_uri ?? '');
    if (jwksUri.protocol !== 'https:' && !this.allowHttp) throw new Error('jwks_uri phải dùng https');
    // Chỉ giãn cách việc tải khoá: token ký bằng khoá đã nhớ vẫn được nhận khi máy chủ định danh hỏng.
    return createRemoteJWKSet(jwksUri, {
      timeoutDuration: 5_000,
      [customFetch]: (url, options) =>
        this.backoff.run(jwksUri.href, async () => {
          const reply = await fetch(url, options);
          if (reply.status !== 200) throw new Error(`Máy chủ khoá trả về mã ${reply.status}`);
          return reply;
        }),
    });
  }
}
