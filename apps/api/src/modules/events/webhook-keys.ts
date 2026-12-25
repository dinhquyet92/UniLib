import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TenantContext } from '../../tenancy/tenant-context.js';

/**
 * Khoá ký của từng nơi nhận, suy ra từ khoá gốc của trường ở tệp <SECRETS_DIR>/<mã ngắn>/webhook-key. Nhờ vậy CSDL không giữ
 * khoá nào, mà API vẫn đưa được khoá cho người khai. Đổi khoá gốc là đổi mọi khoá.
 */
export class WebhookKeys {
  constructor(
    private readonly secretsDir: string,
    private readonly tenants: TenantContext,
  ) {}

  /** null: người vận hành chưa đặt khoá gốc. */
  async ring(): Promise<((endpointId: string, version: number) => string) | null> {
    let root: string;
    try {
      root = (await readFile(join(this.secretsDir, this.tenants.require().slug, 'webhook-key'), 'utf8')).trim();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    if (root.length < 32) throw new Error('Khoá gốc webhook-key phải dài ít nhất 32 ký tự');
    return (endpointId, version) => `whsec_${createHmac('sha256', root).update(`webhook:${endpointId}:${version}`).digest('base64url')}`;
  }
}

/** Giá trị header X-UniLib-Signature. Đang xoay khoá thì có hai chữ ký, bên nhận chấp nhận khi khớp một. */
export function signature(keys: readonly string[], body: string, at = Math.floor(Date.now() / 1000)): string {
  return [`t=${at}`, ...keys.map((key) => `v1=${createHmac('sha256', key).update(`${at}.${body}`).digest('hex')}`)].join(',');
}
