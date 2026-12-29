import { Inject, Injectable } from '@nestjs/common';
import type { Tx } from '../../../database/database.js';
import { CatalogingService } from '../cataloging.service.js';
import type { MarcRecord } from '../marc-files.js';

export { MarcError, type MarcRecord, toIso2709, toMarcXml } from '../marc-files.js';

/** Bản MARC 21 của biểu ghi: bản gốc cộng những gì đã sửa bằng biểu mẫu, như nút tải MARC ở màn hình biên mục. */
@Injectable()
export class CatalogMarc {
  constructor(@Inject(CatalogingService) private readonly cataloging: CatalogingService) {}

  of(tx: Tx, ids: readonly string[]): Promise<Map<string, MarcRecord>> {
    return this.cataloging.marcMany(tx, ids);
  }
}
