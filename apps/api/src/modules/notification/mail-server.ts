import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import nodemailer from 'nodemailer';
import type { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { TenantContext } from '../../tenancy/tenant-context.js';
import type { Letter } from './render.js';

interface Settings {
  readonly host: string;
  readonly port: number;
  readonly user: string | null;
  readonly from: string;
}
export interface Mailbox {
  send(to: string, letter: Letter, id: string): Promise<void>;
  close(): void;
}

/** Thư này không bao giờ gửi được, thử lại cũng vậy: địa chỉ không có, hay máy chủ từ chối nội dung. */
export class RejectedLetter extends Error {}

const ADDRESS = /^[^\s@<>"]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i;

function parse(config: Record<string, unknown>): Settings {
  const { host, port = 587, user = null, from } = config;
  if (typeof host !== 'string' || !host) throw new Error('Cấu hình smtp thiếu host');
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Cấu hình smtp có port sai');
  if (user !== null && typeof user !== 'string') throw new Error('Cấu hình smtp có user sai');
  if (typeof from !== 'string' || !ADDRESS.test(from)) throw new Error('Cấu hình smtp thiếu from hoặc from không phải địa chỉ email');
  return { host, port, user, from };
}

/** Máy chủ thư của trường đang phục vụ: dòng 'smtp' trong tenancy.integration, mật khẩu ở tệp bí mật của trường. */
export class MailServers {
  constructor(
    private readonly db: Database,
    private readonly tenants: TenantContext,
    private readonly secretsDir: string,
    /** Cho phép không mã hoá đường truyền, chỉ cho máy phát triển và bài thử. */
    private readonly allowPlain: boolean,
  ) {}

  async configured(): Promise<boolean> {
    return (await this.config()) !== null;
  }

  async open(senderName: string): Promise<Mailbox> {
    const { host, port, user, from } = parse((await this.config()) ?? {});
    const pass = user === null ? null : (await readFile(join(this.secretsDir, this.tenants.require().slug, 'smtp-password'), 'utf8')).trim();
    const transport = nodemailer.createTransport({
      host, port, secure: port === 465, requireTLS: port !== 465 && !this.allowPlain,
      ...(user !== null && pass !== null && { auth: { user, pass } }),
      pool: true, maxConnections: 1, // cả lô dùng một kết nối
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000,
      disableFileAccess: true, disableUrlAccess: true,
    });
    const domain = ADDRESS.exec(from)![1];
    return {
      async send(to, letter, id) {
        try {
          await transport.sendMail({
            from: { name: senderName, address: from }, to: { name: '', address: to }, ...letter, messageId: `<${id}@${domain}>`,
            headers: { 'Auto-Submitted': 'auto-generated' }, // để trả lời tự động "tôi đang đi vắng" không gửi ngược lại
          });
        } catch (error) {
          const { responseCode = 0, command, message } = error as { responseCode?: number; command?: string; message: string };
          if (responseCode >= 500 && (command === 'RCPT TO' || command === 'DATA')) throw new RejectedLetter(message);
          throw error;
        }
      },
      close: () => transport.close(),
    };
  }

  private async config(): Promise<Record<string, unknown> | null> {
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ config: Record<string, unknown> }>(sql`SELECT config FROM tenancy.my_integration WHERE kind = 'smtp'`));
    return row?.config ?? null;
  }
}
