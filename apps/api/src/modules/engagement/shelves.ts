import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { invalid } from '../catalog/public.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_SHELVES = 50;
const MAX_ITEMS = 500;

/** Tủ sách của bạn đọc. Chỉ chủ nhân thấy (RLS). */
@Injectable()
export class Shelves {
  constructor(@Inject(Database) private readonly db: Database) {}

  list(personId: string) {
    return this.db.transaction((tx) =>
      tx.query(sql`
        SELECT s.id, s.name,
               coalesce((SELECT jsonb_agg(jsonb_build_object('instanceId', t.instance_id,
                                  'title', CASE WHEN i.visibility = 'public' THEN i.title END) ORDER BY t.added_at DESC)
                           FROM engagement.shelf_item t
                           JOIN catalog.instance i ON (i.tenant_id, i.id) = (t.tenant_id, t.instance_id)
                          WHERE (t.tenant_id, t.shelf_id) = (s.tenant_id, s.id)), '[]') AS items
          FROM engagement.shelf s WHERE s.person_id = ${personId} ORDER BY s.name`));
  }

  async create(personId: string, name: unknown) {
    const clean = typeof name === 'string' ? name.trim().normalize('NFC') : '';
    if (!clean || clean.length > 100) throw invalid({ name: 'Hãy đặt tên tủ, tối đa 100 ký tự' });
    try {
      return await this.db.transaction(async (tx) => {
        const [{ n } = { n: 0 }] = await tx.query<{ n: number }>(sql`SELECT count(*)::int AS n FROM engagement.shelf WHERE person_id = ${personId}`);
        if (n >= MAX_SHELVES) throw new ConflictException(`Mỗi người tối đa ${MAX_SHELVES} tủ sách`);
        const [shelf] = await tx.query<{ id: string }>(sql`
          INSERT INTO engagement.shelf (person_id, name) VALUES (${personId}, ${clean}) RETURNING id`);
        return { id: shelf!.id };
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw invalid({ name: 'Bạn đã có tủ cùng tên' });
      throw error;
    }
  }

  async remove(personId: string, id: string) {
    const [gone] = await this.db.transaction((tx) =>
      tx.query(sql`DELETE FROM engagement.shelf WHERE id = ${id} AND person_id = ${personId} RETURNING id`));
    if (!gone) throw new NotFoundException('Không còn tủ sách này');
    return { id };
  }

  add(personId: string, shelfId: string, instanceId: unknown) {
    if (typeof instanceId !== 'string' || !UUID.test(instanceId)) throw invalid({ instanceId: 'Mã tài liệu không hợp lệ' });
    return this.db.transaction(async (tx) => {
      const [shelf] = await tx.query<{ n: number }>(sql`
        SELECT (SELECT count(*)::int FROM engagement.shelf_item t WHERE (t.tenant_id, t.shelf_id) = (s.tenant_id, s.id)) AS n
          FROM engagement.shelf s WHERE s.id = ${shelfId} AND s.person_id = ${personId} FOR UPDATE`);
      if (!shelf) throw new NotFoundException('Không còn tủ sách này');
      if (shelf.n >= MAX_ITEMS) throw new ConflictException(`Mỗi tủ tối đa ${MAX_ITEMS} tài liệu`);
      const [instance] = await tx.query(sql`SELECT 1 AS found FROM catalog.instance WHERE id = ${instanceId} AND visibility = 'public'`);
      if (!instance) throw new NotFoundException('Không có tài liệu này');
      await tx.query(sql`
        INSERT INTO engagement.shelf_item (shelf_id, person_id, instance_id) VALUES (${shelfId}, ${personId}, ${instanceId})
        ON CONFLICT DO NOTHING`);
      return { instanceId };
    });
  }

  async take(personId: string, shelfId: string, instanceId: string) {
    const [gone] = await this.db.transaction((tx) =>
      tx.query(sql`DELETE FROM engagement.shelf_item
                    WHERE shelf_id = ${shelfId} AND instance_id = ${instanceId} AND person_id = ${personId} RETURNING instance_id`));
    if (!gone) throw new NotFoundException('Tài liệu không có trong tủ này');
    return { instanceId };
  }
}
