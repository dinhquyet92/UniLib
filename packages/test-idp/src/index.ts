import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from 'jose';

export interface TestUser {
  readonly sub: string;
  readonly code?: string;
  readonly email?: string;
  readonly amr?: string[];
}

interface Grant {
  readonly user: TestUser;
  readonly sid: string;
  readonly clientId: string;
  readonly nonce?: string;
  readonly challenge?: string;
}

/**
 * Máy chủ định danh giả, CHỈ cho bài thử. Token có cùng hình dạng với WSO2 Identity
 * Server 7.1 (đã đối chiếu với bản thật): access token kiểu at+jwt không có amr, refresh
 * token đổi mới sau mỗi lần dùng, logout token có sid.
 */
export class TestIdp {
  user: TestUser | null = null;
  /** Đổi token trước khi ký, để bài thử tạo ra token sai theo ý muốn. */
  tamper: ((claims: JWTPayload, kind: 'id' | 'access') => JWTPayload) | null = null;
  /** Làm chậm việc làm mới token, để thử nhiều yêu cầu đến cùng lúc. */
  refreshDelayMs = 0;
  accessTokenTtl = 300;
  refreshCalls = 0;
  readonly locked = new Set<string>();
  private readonly codes = new Map<string, Grant>();
  private readonly refreshTokens = new Map<string, Grant>();

  private constructor(
    readonly issuer: string,
    private readonly clients: Map<string, string>,
    private readonly key: CryptoKey,
    private readonly jwk: object,
    private readonly server: ReturnType<typeof createServer>,
  ) {}

  static async start(clients: Record<string, string>): Promise<TestIdp> {
    const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    let idp: TestIdp;
    const server = createServer((request, response) => {
      idp.handle(request, response).catch((error: Error) => response.writeHead(500).end(error.message));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}/oauth2/token`;
    idp = new TestIdp(issuer, new Map(Object.entries(clients)), privateKey, jwk, server);
    return idp;
  }

  stop(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  sign(claims: JWTPayload, typ: string, ttl = 300): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ iss: this.issuer, iat: now, nbf: now, exp: now + ttl, jti: randomUUID(), ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1', typ })
      .sign(this.key);
  }

  accessToken(sub: string, clientId: string, claims: JWTPayload = {}): Promise<string> {
    const base = { sub, aud: clientId, azp: clientId, client_id: clientId, ...claims };
    return this.sign(this.tamper?.(base, 'access') ?? base, 'at+jwt', this.accessTokenTtl);
  }

  idToken(user: TestUser, clientId: string, claims: JWTPayload = {}): Promise<string> {
    const base = {
      sub: user.sub,
      aud: clientId,
      azp: clientId,
      amr: user.amr ?? ['BasicAuthenticator'],
      ...(user.code && { student_code: user.code }),
      ...(user.email && { email: user.email }),
      ...claims,
    };
    return this.sign(this.tamper?.(base, 'id') ?? base, 'JWT');
  }

  logoutToken(clientId: string, claims: JWTPayload): Promise<string> {
    return this.sign(
      { aud: clientId, events: { 'http://schemas.openid.net/event/backchannel-logout': {} }, ...claims },
      'logout+jwt',
      120,
    );
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', this.issuer);
    const json = (status: number, body: unknown) =>
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const at = (path: string) => new URL(path, this.issuer).href;

    if (url.pathname === '/oauth2/token/.well-known/openid-configuration') {
      return void json(200, {
        issuer: this.issuer,
        authorization_endpoint: at('/oauth2/authorize'),
        token_endpoint: this.issuer,
        jwks_uri: at('/oauth2/jwks'),
        end_session_endpoint: at('/oidc/logout'),
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
      });
    }
    if (url.pathname === '/oauth2/jwks') return void json(200, { keys: [this.jwk] });
    if (url.pathname === '/oauth2/authorize') {
      const query = url.searchParams;
      const back = new URL(query.get('redirect_uri') ?? '');
      back.searchParams.set('state', query.get('state') ?? '');
      if (this.user) {
        const code = randomUUID();
        this.codes.set(code, {
          user: this.user,
          sid: randomUUID(),
          clientId: query.get('client_id') ?? '',
          nonce: query.get('nonce') ?? undefined,
          challenge: query.get('code_challenge') ?? undefined,
        });
        back.searchParams.set('code', code);
      } else {
        back.searchParams.set('error', 'access_denied');
      }
      return void response.writeHead(302, { location: back.href }).end();
    }
    if (url.pathname === '/oauth2/token' && request.method === 'POST') {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const form = new URLSearchParams(raw);
      // Như WSO2: header Basic được đọc nguyên văn, không giải mã %5F.
      const basic = /^Basic (.+)$/.exec(request.headers.authorization ?? '')?.[1];
      const [id = '', secret] = basic
        ? Buffer.from(basic, 'base64').toString().split(':')
        : [form.get('client_id') ?? '', form.get('client_secret') ?? ''];
      if (!secret || this.clients.get(id) !== secret) return void json(401, { error: 'invalid_client' });

      let grant: Grant | undefined;
      if (form.get('grant_type') === 'authorization_code') {
        const code = form.get('code') ?? '';
        grant = this.codes.get(code);
        this.codes.delete(code);
        const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
        if (grant?.challenge !== challenge) grant = undefined;
      } else {
        this.refreshCalls++;
        if (this.refreshDelayMs) await new Promise((resolve) => setTimeout(resolve, this.refreshDelayMs));
        const token = form.get('refresh_token') ?? '';
        grant = this.refreshTokens.get(token);
        this.refreshTokens.delete(token);
      }
      if (!grant || grant.clientId !== id || this.locked.has(grant.user.sub)) {
        return void json(400, { error: 'invalid_grant' });
      }
      const refresh = randomUUID();
      this.refreshTokens.set(refresh, grant);
      return void json(200, {
        token_type: 'Bearer',
        expires_in: this.accessTokenTtl,
        access_token: await this.accessToken(grant.user.sub, id),
        refresh_token: refresh,
        id_token: await this.idToken(grant.user, id, { sid: grant.sid, ...(grant.nonce && { nonce: grant.nonce }) }),
      });
    }
    response.writeHead(404).end();
  }
}
