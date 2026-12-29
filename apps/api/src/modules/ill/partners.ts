import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { audit } from '../catalog/public.js';
import { fail, Form, type Raw } from './input.js';

export interface Partner {
  readonly id: string; readonly name: string; readonly email: string | null; readonly address: string | null; readonly note: string | null;
  /** false: thôi trao đổi, không chọn được cho yêu cầu mới. */
  readonly active: boolean;
}
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** Thư viện ngoài. Dùng chung cả trường, không theo cơ sở. */
@Injectable()
export class Partners {
  constructor(@Inject(Database) private readonly db: Database) {}

  list(): Promise<Partner[]> {
    return this.db.transaction((tx) => tx.query<Partner & Record<string, unknown>>(sql`
      SELECT id, name, email, address, note, active FROM ill.partner ORDER BY active DESC, name, id LIMIT 1000`));
  }

  create(actor: string, body: Raw): Promise<{ readonly id: string }> {
    const { name, email, address, note } = this.read(body);
    return this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO ill.partner (name, email, address, note) VALUES (${name}, ${email}, ${address}, ${note})
        ON CONFLICT (tenant_id, name) DO NOTHING RETURNING id`);
      if (!row) throw fail('partner_taken');
      await audit(tx, actor, 'ill.partner.create', `ill-partners/${row.id}`, { name });
      return { id: row.id };
    });
  }

  update(actor: string, id: string, body: Raw): Promise<{ readonly id: string }> {
    const { name, email, address, note } = this.read(body);
    const active = body.active !== false;
    return this.db.transaction(async (tx) => {
      const [taken] = await tx.query(sql`SELECT 1 AS found FROM ill.partner WHERE name = ${name} AND id <> ${id}`);
      if (taken) throw fail('partner_taken');
      const [row] = await tx.query(sql`
        UPDATE ill.partner SET name = ${name}, email = ${email}, address = ${address}, note = ${note}, active = ${active} WHERE id = ${id} RETURNING 1 AS found`);
      if (!row) throw new NotFoundException('Không có đối tác này');
      await audit(tx, actor, 'ill.partner.update', `ill-partners/${id}`, { name, active });
      return { id };
    }).catch((error: unknown) => {
      // Hai người cùng đặt một tên.
      if ((error as { constraint?: string }).constraint === 'partner_tenant_id_name_key') throw fail('partner_taken');
      throw error;
    });
  }

  private read(body: Raw) {
    const form = new Form(body);
    const name = form.text('name', 200, 'Hãy nhập tên thư viện');
    const email = form.text('email', 254);
    if (email && !EMAIL.test(email)) form.wrong('email', 'Địa chỉ email không hợp lệ');
    const address = form.text('address', 500);
    const note = form.text('note', 1000);
    form.done();
    return { name: name ?? '', email, address, note };
  }
}
