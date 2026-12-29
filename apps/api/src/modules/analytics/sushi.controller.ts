import { createHmac, timingSafeEqual } from 'node:crypto';
import { Controller, Get, Inject, NotFoundException, Param, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { Access } from '../../auth/public.js';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { requestIp } from '../../http/request-context.js';
import { TenantContext } from '../../tenancy/tenant-context.js';
import { Features } from '../events/public/features.js';
import { Enforcer } from '../rate-limit/public.js';
import { buildReport, coverage, institution, PLATFORM } from './counter51/build.js';
import { type Exception, exception, statusOf } from './counter51/exceptions.js';
import { toJson } from './counter51/format.js';
import { isReport, parseRequest, type ReportKey, REPORTS } from './counter51/request.js';
import { hashKey, SUSHI } from './sushi-clients.controller.js';

/** 30 yêu cầu mỗi phút cho mỗi bên thu thập; chưa nhận ra ai thì tính theo IP. */
const LIMIT = { perSecond: 0.5, burst: 30 };
/** COUNTER 5.1 chỉ cho TR và DR ở nền tảng sách, tạp chí, cơ sở dữ liệu; kho của trường là Host_Type Repository, nên chỉ có IR và PR. */
const SERVED: readonly ReportKey[] = ['pr', 'ir'];
const CREDENTIALS = ['customer_id', 'requestor_id', 'api_key'] as const;
const NOBODY = Buffer.alloc(32);

interface Client {
  readonly id: string;
  readonly name: string;
  readonly hash: Buffer;
}
type Query51 = Record<string, unknown>;

/**
 * Máy chủ COUNTER_SUSHI 5.1 (docs/dac-ta/bao-quan-thong-ke.md, mục 3.4). `public` với AccessGuard vì bên thu thập không có token:
 * mọi đường trừ status tự kiểm khoá ở `serve`. Trường suy ra từ tên miền, nên khoá trường này không dùng được ở trường khác.
 */
@Controller('v1/sushi/r51')
@Access('public')
export class SushiController {
  private readonly salt = loadConfig().rateLimitSalt;

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(Enforcer) private readonly enforcer: Enforcer,
  ) {}

  @Get('status')
  async status() {
    return [{ Description: 'UniLib COUNTER_SUSHI API, Release 5.1', Service_Active: await this.features.isOn(SUSHI) }];
  }

  @Get('members')
  members(@Query() query: Query51, @Res() reply: FastifyReply) {
    return this.serve(query, reply, async ({ name }) => {
      const { id } = await this.db.transaction(institution);
      return [{ Customer_ID: query.customer_id, Requestor_ID: query.requestor_id, Name: name, Institution_ID: { Proprietary: [`${PLATFORM}:${id}`] } }];
    });
  }

  @Get('reports')
  reports(@Query() query: Query51, @Res() reply: FastifyReply) {
    return this.serve(query, reply, async () => {
      const { first, last } = await this.db.transaction(coverage);
      return SERVED.map((key) => ({
        Report_Name: REPORTS[key].name, Report_ID: REPORTS[key].id, Release: '5.1', Report_Description: `${REPORTS[key].name} (${REPORTS[key].id})`, Path: `/r51/reports/${key}`,
        ...(first && last && first <= last && { First_Month_Available: first, Last_Month_Available: last }),
      }));
    });
  }

  @Get('reports/:id')
  report(@Param('id') id: string, @Query() query: Query51, @Res() reply: FastifyReply) {
    // Đường không có thật là 404 trước cả khi xem khoá (Appendix D).
    if (!isReport(id) || !SERVED.includes(id)) throw new NotFoundException();
    return this.serve(query, reply, async () => {
      const request = parseRequest(id, query, CREDENTIALS);
      if ('Code' in request) return request;
      return toJson(await this.db.transaction((tx) => buildReport(tx, id, request, { wholeMonths: true })));
    });
  }

  private async serve(query: Query51, reply: FastifyReply, make: (client: Client) => Promise<object>) {
    if (!(await this.features.isOn(SUSHI))) throw new NotFoundException();
    const client = await this.identify(query);
    const subject = 'Code' in client ? `ip:${requestIp() ?? ''}` : client.id;
    const { allowed, retryAfter } = await this.enforcer.limiter.take({ key: this.bucket(subject), ...LIMIT });
    reply.header('cache-control', 'no-store');
    if (!allowed) return this.refuse(reply.header('retry-after', String(retryAfter)), exception(1020));
    if ('Code' in client) return this.refuse(reply, client);
    const body = await make(client);
    if ('Code' in body) return this.refuse(reply, body as Exception);
    return reply.send(body);
  }

  private refuse(reply: FastifyReply, error: Exception) {
    return reply.code(statusOf(error)).send(error);
  }

  /** Sai mã nào hay khoá đã tắt đều trả cùng một lỗi, để không dò được bên nào đang có khoá. */
  private async identify(query: Query51): Promise<Client | Exception> {
    const [customer, requestor, key] = CREDENTIALS.map((name) => query[name]);
    if (typeof customer !== 'string' || typeof requestor !== 'string' || !customer || !requestor) return exception(1030, 'customer_id and requestor_id are required');
    const [client] = await this.db.transaction((tx) => tx.query<Client & Record<string, unknown>>(sql`
      SELECT id, name, api_key_hash AS hash FROM analytics.sushi_client WHERE customer_id = ${customer} AND requestor_id = ${requestor} AND enabled`));
    const same = timingSafeEqual(hashKey(typeof key === 'string' ? key : ''), client?.hash ?? NOBODY);
    if (!client || !same) return exception(2020);
    await this.db.transaction((tx) => tx.query(sql`
      UPDATE analytics.sushi_client SET last_used_at = now()
       WHERE id = ${client.id} AND (last_used_at IS NULL OR last_used_at < now() - interval '1 hour')`));
    return client;
  }

  /** Khoá bộ đếm không chứa IP nguyên văn. */
  private bucket(subject: string): string {
    const { id } = this.context.require();
    return `rl:{${id}}:sushi:${createHmac('sha256', this.salt).update(`${id}\0${subject}`).digest('base64url').slice(0, 22)}`;
  }
}
