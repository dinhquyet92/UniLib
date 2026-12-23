import { Inject, Injectable } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import type { Level } from './decide.js';

export interface NewPolicy {
  readonly level: Level;
  readonly licence: {
    readonly name: string;
    readonly basis: string;
    readonly allowDownload: boolean;
    readonly concurrentLimit: number | null;
    /** YYYY-MM-DD; tới ngày (không gồm), null là không thời hạn. */
    readonly from: string;
    readonly until: string | null;
  };
  readonly affiliations: readonly string[] | null;
  readonly onsiteOnly: boolean;
  readonly embargoUntil: string | null;
}

/** Ghi quyền đọc cho tài liệu số mới nạp. */
@Injectable()
export class Policies {
  constructor(@Inject(Database) private readonly db: Database) {}

  async create(objectId: string, { level, licence, affiliations, onsiteOnly, embargoUntil }: NewPolicy): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO access.licence (name, basis, allow_download, concurrent_limit, valid)
        VALUES (${licence.name}, ${licence.basis}, ${licence.allowDownload}, ${licence.concurrentLimit},
                daterange(${licence.from}::date, ${licence.until}::date)) RETURNING id`);
      await tx.query(sql`
        INSERT INTO access.policy (digital_object_id, licence_id, level, affiliations, onsite_only, embargo_until)
        VALUES (${objectId}, ${row?.id}, ${level}, ${affiliations}, ${onsiteOnly}, ${embargoUntil})`);
    });
  }
}
