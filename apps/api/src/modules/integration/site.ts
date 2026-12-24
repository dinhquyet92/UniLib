import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { Addresses } from '../../tenancy/addresses.js';

export interface Site {
  /** Kho cho LMS và bên thu thập: https://kho.truong.edu.vn/server */
  readonly server: string;
  /** Cổng bạn đọc: https://lib.truong.edu.vn */
  readonly web: string;
  readonly name: string;
  readonly email: string;
}

@Injectable()
export class SiteReader {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Addresses) private readonly addresses: Addresses,
  ) {}

  /** null: trường chưa mở kho, tức là chưa khai tên miền kho hay cổng bạn đọc. */
  find(): Promise<Site | null> {
    return this.db.transaction(async (tx) => {
      const [repo, web] = [await this.addresses.of('repo'), await this.addresses.of('web')];
      if (!repo || !web) return null;
      const [brand] = await tx.query<{ library: string | null; school: string | null; email: string | null }>(sql`
        SELECT library_name ->> 'vi' AS library, school_name ->> 'vi' AS school, contact ->> 'email' AS email
          FROM platform.brand WHERE status = 'published'`);
      return {
        server: `${repo}/server`,
        web,
        name: [brand?.library, brand?.school].filter(Boolean).join(' - ') || new URL(web).hostname,
        email: brand?.email || `postmaster@${new URL(web).hostname}`,
      };
    });
  }

  async require(): Promise<Site> {
    const site = await this.find();
    if (!site) throw new NotFoundException();
    return site;
  }
}
