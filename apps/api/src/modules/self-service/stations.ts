import { Inject, Injectable } from '@nestjs/common';
import { MachineClients, type MachineScope } from '../../auth/public/machine.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { invalid } from '../catalog/public.js';
import { Features } from '../events/public/features.js';

/** Màn hình này chỉ chạm máy của trạm tự mượn; máy hỏi không nợ khai ở phần đồng bộ đào tạo. */
const SCOPE: MachineScope = 'sip:session';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

@Injectable()
export class Stations {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(MachineClients) private readonly machines: MachineClients,
    @Inject(Features) private readonly features: Features,
  ) {}

  async list() {
    const libraries = await this.db.transaction((tx) =>
      tx.query<{ id: string; code: string; name: Record<string, string> }>(sql`SELECT id, code, name FROM iam.library ORDER BY code`));
    return { enabled: await this.features.isOn('self_service'), stations: await this.machines.list(SCOPE), libraries };
  }

  async create(body: Record<string, unknown>, by: string) {
    const libraryId = typeof body.libraryId === 'string' && UUID.test(body.libraryId) ? body.libraryId : null;
    const [library] = libraryId
      ? await this.db.transaction((tx) => tx.query(sql`SELECT 1 AS ok FROM iam.library WHERE id = ${libraryId}`))
      : [];
    if (!library) throw invalid({ libraryId: 'Hãy chọn cơ sở đặt trạm' });
    return this.machines.create({ clientId: body.clientId, name: body.name, scope: SCOPE, libraryId }, by);
  }

  update(id: string, body: Record<string, unknown>, by: string) {
    return this.machines.update(id, SCOPE, { name: body.name, enabled: body.enabled }, by);
  }

  remove(id: string, by: string) {
    return this.machines.remove(id, SCOPE, by);
  }
}
