import { randomBytes, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';

export interface School {
  readonly id: string;
  readonly slug: string;
  readonly host: string;
  readonly instanceId: string;
}

/** Trường thử có nhận diện, một tài liệu công khai, một bản in và một bạn đọc. */
export async function createSchool(admin: Pool, label: string): Promise<School> {
  const slug = `${label}${randomBytes(3).toString('hex')}`;
  const host = `lib.${slug}.example`;
  const { rows } = await admin.query(
    `INSERT INTO tenancy.tenant (slug, name, status) VALUES ($1, $1, 'active') RETURNING id`,
    [slug],
  );
  const id: string = rows[0].id;
  const instanceId = randomUUID();
  const run = (text: string, ...values: unknown[]) => admin.query(text, [id, ...values]);
  await run(`INSERT INTO tenancy.domain VALUES ($2, $1, 'web', true, now())`, host);
  await run(
    `INSERT INTO platform.brand (tenant_id, version, status, published_at, school_name, library_name,
                                 primary_color, accent_color)
     VALUES ($1, 1, 'published', now(), jsonb_build_object('vi', $2::text), '{"vi":"Thư viện"}', '#6b1426', '#e8c987')`,
    slug,
  );
  await run(
    `INSERT INTO catalog.instance (tenant_id, id, kind, title, visibility, first_public_at)
     VALUES ($1, $2, 'book', $3, 'public', now())`,
    instanceId,
    `Sách của ${slug}`,
  );
  await run(`INSERT INTO iam.library (tenant_id, code, name) VALUES ($1, 'MAIN', '{"vi":"x"}')`);
  await run(`INSERT INTO iam.person (tenant_id, external_id, full_name) VALUES ($1, 'SV1', $2)`, slug);
  await run(
    `INSERT INTO catalog.item (tenant_id, instance_id, library_id, barcode)
     SELECT $1, $2, id, 'BC1' FROM iam.library WHERE tenant_id = $1`,
    instanceId,
  );
  return { id, slug, host, instanceId };
}
