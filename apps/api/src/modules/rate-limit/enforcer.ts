import { HttpException, Inject, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { MACHINE, type Machine } from '../../auth/machine-token.js';
import { PRINCIPAL, type Principal } from '../../auth/principal.js';
import { loadConfig } from '../../config.js';
import { ClientIp } from '../../http/client-ip.js';
import { problemBody, PROBLEM_TYPE } from '../../http/problem.js';
import { traceIdOf } from '../../http/trace.js';
import { TenantContext, type Tenant } from '../../tenancy/tenant-context.js';
import { TenantDirectory } from '../../tenancy/tenant-directory.js';
import { type Limiter, subjectKey, type Verdict } from './limiter.js';
import { type Limits, Policies, type Policy } from './policy.js';

/** `canDownload` và tải tệp của LMS không bao giờ bị 429 (mục 6): LMS không hiểu 429 và sẽ hiện tệp mở là bị hạn chế. */
const LMS_NEVER_BLOCK = ['/server/api/authz/', '/server/api/core/bitstreams/'];

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

interface Denied {
  readonly kind: string;
  readonly retryAfter: number;
}

export const LIMITER = Symbol('rate-limiter');

/**
 * Hai lớp (docs/dac-ta/api-cong-khai.md, mục 3.1): lớp 1 chạy ở onRequest theo LMS, IP rồi trường; lớp 2 sau AccessGuard
 * theo client_id hoặc người, vì chỉ tin danh tính khi token đã được kiểm. Chế độ `observe` chỉ đếm, `enforce` mới trả 429.
 */
@Injectable()
export class Enforcer {
  private readonly config = loadConfig();
  private readonly clientIp = new ClientIp(this.config.trustedProxies);
  private readonly salt = this.config.rateLimitSalt;
  private readonly gatewayKey = this.config.mediaGatewayKey;
  private warnedAt = 0;

  constructor(
    @Inject(LIMITER) readonly limiter: Limiter,
    @Inject(Policies) private readonly policies: Policies,
    @Inject(TenantDirectory) private readonly directory: TenantDirectory,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  /** Đăng ký ở createApp, sau hook nhận trường. */
  register(fastify: FastifyInstance): void {
    fastify.addHook('onRequest', async (request, reply) => {
      const path = request.url.split('?')[0] ?? '';
      if (path === '/healthz') return;
      // Media-gateway chỉ được miễn sau khi khoá đã so đúng, không miễn theo đường dẫn.
      if (this.gatewayKey && same(String(request.headers.authorization ?? ''), `Bearer ${this.gatewayKey}`)) return;
      const tenant = await this.directory.resolve(request.hostname);
      if (!tenant) return;
      try {
        const denied = await this.layerOne(request, tenant, path);
        if (denied) return this.refuse(reply, request, denied.retryAfter);
      } catch (error) {
        // Lỗi ở chính bộ giới hạn (CSDL cấu hình hỏng) không được làm ngừng thư viện.
        this.warn(`Giới hạn tốc độ lớp 1 lỗi: ${(error as Error).message}`);
      }
    });
  }

  /** null: cho qua (kể cả khi chỉ quan sát). */
  private async layerOne(request: FastifyRequest, tenant: Tenant, path: string): Promise<Denied | null> {
    const policy = await this.policies.of(tenant);
    if (policy.mode === 'off') return null;
    const ip = this.clientIp.of(request.raw.socket.remoteAddress, request.headers['x-forwarded-for']);
    const lms = ip ? policy.lms(ip) : undefined;
    const denied: Denied[] = [];
    let exempt = false;

    if (lms) {
      // LMS có thùng riêng, không trừ vào trường. Chỉ đếm và cảnh báo ở đường bắt buộc phải qua.
      const verdict = await this.take(tenant, policy, 'lms', lms.id, lms);
      if (!verdict.allowed) {
        denied.push({ kind: 'lms', retryAfter: verdict.retryAfter });
        exempt = LMS_NEVER_BLOCK.some((prefix) => path.startsWith(prefix));
        if (exempt) this.warn(`LMS vượt hạn mức ở ${path}, vẫn cho qua (trường ${tenant.slug})`);
      }
    } else {
      if (ip) {
        const verdict = await this.take(tenant, policy, 'ip', ip, policy.ip(ip));
        if (!verdict.allowed) denied.push({ kind: 'ip', retryAfter: verdict.retryAfter });
      }
      // Một IP dội không được làm cạn phần của cả trường: chỉ trừ trường khi IP còn trong hạn mức.
      if (denied.length === 0) {
        const verdict = await this.take(tenant, policy, 'tenant', 'all', policy.tenant);
        if (!verdict.allowed) denied.push({ kind: 'tenant', retryAfter: verdict.retryAfter });
      }
    }
    return this.judge(tenant, policy, denied, { path, exempt });
  }

  /** Lớp 2, gọi từ interceptor khi đã biết ai gọi. */
  async layerTwo(tenant: Tenant, who: { clientId: string } | { personId: string }): Promise<Denied | null> {
    const policy = await this.policies.of(tenant);
    if (policy.mode === 'off') return null;
    const [kind, subject, limits] = 'clientId' in who
      ? (['client', who.clientId, policy.client(who.clientId)] as const)
      : (['person', who.personId, policy.person()] as const);
    const verdict = await this.take(tenant, policy, kind, subject, limits);
    return this.judge(tenant, policy, verdict.allowed ? [] : [{ kind, retryAfter: verdict.retryAfter }], { path: '', exempt: false });
  }

  private take(tenant: Tenant, policy: Policy, kind: string, subject: string, limits: Limits): Promise<Verdict> {
    void policy;
    return this.limiter.take({ key: subjectKey(this.salt, tenant.id, kind, subject), ...limits });
  }

  private async judge(tenant: Tenant, policy: Policy, denied: Denied[], { path, exempt }: { path: string; exempt: boolean }): Promise<Denied | null> {
    const first = denied[0];
    if (!first) return null;
    // Đếm cả khi chỉ quan sát: đó là số "đáng lẽ bị chặn" để đối chiếu trước khi bật enforce.
    await this.limiter.count(tenant.id, first.kind).catch(() => undefined);
    if (policy.mode !== 'enforce' || exempt) return null;
    // Chưa khai LMS thì /server/* ở lại chế độ quan sát dù phần còn lại đã enforce (mục 6, bước 4).
    if (path.startsWith('/server/') && !policy.hasLms) return null;
    return first;
  }

  private refuse(reply: FastifyReply, request: FastifyRequest, retryAfter: number) {
    return reply
      .code(429)
      .type(PROBLEM_TYPE)
      .header('retry-after', String(retryAfter))
      .header('cache-control', 'no-store')
      .send(problemBody(429, rateLimited(retryAfter), traceIdOf(request)));
  }

  private warn(message: string): void {
    if (Date.now() - this.warnedAt > 60_000) {
      this.warnedAt = Date.now();
      console.warn(message);
    }
  }
}

const rateLimited = (retryAfter: number) => ({ statusCode: 429, code: 'rate_limited', message: 'Quá nhiều yêu cầu, thử lại sau', retryAfter });

/** Lớp 2: chạy sau AccessGuard nên MACHINE và PRINCIPAL đã có nếu token hợp lệ. */
@Injectable()
export class RateLimitInterceptor implements NestInterceptor {
  constructor(
    @Inject(Enforcer) private readonly enforcer: Enforcer,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    const request = context.switchToHttp().getRequest<FastifyRequest & { [MACHINE]?: Machine; [PRINCIPAL]?: Principal }>();
    const machine = request[MACHINE];
    const person = request[PRINCIPAL]?.person;
    if (machine || person) {
      let denied: Denied | null = null;
      try {
        denied = await this.enforcer.layerTwo(this.context.require(), machine ? { clientId: machine.clientId } : { personId: (person as { id: string }).id });
      } catch {
        // Hỏng ở bộ giới hạn: cho qua.
      }
      if (denied) {
        context.switchToHttp().getResponse<FastifyReply>().header('retry-after', String(denied.retryAfter));
        throw new HttpException(rateLimited(denied.retryAfter), 429);
      }
    }
    return next.handle();
  }
}
