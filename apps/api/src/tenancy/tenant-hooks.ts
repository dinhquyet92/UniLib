import type { FastifyInstance, FastifyRequest } from 'fastify';
import { problemBody, PROBLEM_TYPE } from '../http/problem.js';
import { traceIdOf } from '../http/trace.js';
import type { Tenant, TenantContext } from './tenant-context.js';
import type { TenantDirectory } from './tenant-directory.js';

const HEALTH_PATH = '/healthz'; // bộ cân bằng tải gọi bằng IP, không thuộc trường nào

/**
 * Suy ra trường từ header Host, thứ mà proxy phía trước đã đối chiếu với chứng chỉ TLS.
 * Không đọc X-Forwarded-Host, tham số hay thân yêu cầu.
 */
export function registerTenantHooks(
  fastify: FastifyInstance,
  directory: TenantDirectory,
  context: TenantContext,
): void {
  const tenants = new WeakMap<FastifyRequest, Tenant>();

  // Chặn sớm, trước khi đọc thân yêu cầu.
  fastify.addHook('onRequest', async (request, reply) => {
    if (request.url === HEALTH_PATH) return;
    const tenant = await directory.resolve(request.hostname);
    if (!tenant) return reply.code(404).type(PROBLEM_TYPE).send(problemBody(404, { statusCode: 404, message: 'Not Found' }, traceIdOf(request)));
    tenants.set(request, tenant);
  });

  // Vào ngữ cảnh ở preHandler: AsyncLocalStorage đặt từ onRequest có thể mất khi
  // Fastify đọc thân yêu cầu qua sự kiện của socket.
  fastify.addHook('preHandler', (request, _reply, done) => {
    const tenant = tenants.get(request);
    if (tenant) context.run(tenant, done);
    else done();
  });
}
