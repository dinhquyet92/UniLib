import { Inject, Injectable } from '@nestjs/common';
import { loadConfig } from '../../config.js';
import { Database } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { safeGet } from '../../outbound/safe-get.js';
import { normalizeIsbn } from './identifiers.js';
import { derive } from './marc/mapping.js';
import { parseMarcXml } from './marc/marcxml.js';
import { MarcError, toText } from './marc/record.js';
import type { RecordForm } from './record-form.js';
import { invalid } from './support.js';

interface Source {
  readonly name: string;
  readonly url: URL;
  readonly index: string;
  readonly schema: string;
  readonly allowPrivate: boolean;
}
export interface SourceResult {
  readonly source: string;
  readonly error: string | null;
  readonly records: { readonly form: RecordForm; readonly marcText: string; readonly warnings: string[] }[];
}

/**
 * Lấy biểu ghi có sẵn theo ISBN từ thư viện khác qua SRU. Danh sách máy chủ nằm ở dòng 'sru' của
 * tenancy.integration, riêng từng trường, chỉ người vận hành sửa được.
 */
@Injectable()
export class SruClient {
  private readonly allowHttp = loadConfig().allowHttp;

  constructor(@Inject(Database) private readonly db: Database) {}

  async names(): Promise<string[]> {
    return (await this.sources()).map(({ name }) => name);
  }

  /** Hỏi mọi máy chủ cùng lúc. Một máy hỏng không làm mất kết quả của máy khác. */
  async byIsbn(raw: string): Promise<SourceResult[]> {
    const isbn = normalizeIsbn(raw);
    if (!isbn) throw invalid({ isbn: 'ISBN chưa đúng: kiểm tra lại từng chữ số' });
    // Đọc cấu hình xong mới gọi ra ngoài, không giữ kết nối CSDL trong lúc chờ mạng.
    const sources = await this.sources();
    return Promise.all(sources.map((source) => this.ask(source, isbn)));
  }

  private async ask(source: Source, isbn: string): Promise<SourceResult> {
    const { name, index, schema, allowPrivate } = source;
    const url = new URL(source.url);
    const forms = [isbn, isbn10(isbn)].filter((form) => form !== null);
    for (const [key, value] of Object.entries({
      version: '1.1',
      operation: 'searchRetrieve',
      query: forms.map((form) => `${index}=${form}`).join(' or '),
      maximumRecords: '5',
      recordSchema: schema,
    })) url.searchParams.set(key, value);
    try {
      const body = await safeGet(url, { allowPrivate, allowHttp: this.allowHttp, timeoutMs: 8_000, maxBytes: 2_000_000 });
      const { records, diagnostics } = parseMarcXml(body, 5);
      if (!records.length && diagnostics.length) throw new MarcError(diagnostics.join('. '));
      return {
        source: name,
        error: null,
        records: records.flatMap(({ record, errors }) => {
          if (!record || errors.length) return [];
          const { form, warnings } = derive(record);
          // Máy chủ lạ có thể trả về cuốn khác: chỉ nhận biểu ghi mang đúng ISBN đã hỏi.
          return form.title && form.isbn.includes(isbn) ? [{ form, warnings, marcText: toText(record) }] : [];
        }),
      };
    } catch (error) {
      console.error('SRU lỗi:', name, (error as Error).message);
      return { source: name, error: error instanceof MarcError ? `Máy chủ trả lời: ${error.message}` : 'Không lấy được dữ liệu từ máy chủ này', records: [] };
    }
  }

  private async sources(): Promise<Source[]> {
    const [row] = await this.db.transaction((tx) =>
      tx.query<{ config: { servers?: unknown } }>(sql`SELECT config FROM tenancy.my_integration WHERE kind = 'sru'`),
    );
    const servers = Array.isArray(row?.config.servers) ? (row.config.servers as Record<string, unknown>[]) : [];
    return servers.slice(0, 5).flatMap(({ name, url, isbn_index: index = 'bath.isbn', record_schema: schema = 'marcxml', allow_private }) => {
      const word = (value: unknown): value is string => typeof value === 'string' && /^[\w.:/-]+$/.test(value);
      if (typeof name !== 'string' || typeof url !== 'string' || !URL.canParse(url) || !word(index) || !word(schema)) {
        console.error('Cấu hình SRU sai, bỏ qua máy chủ:', name);
        return [];
      }
      return { name, url: new URL(url), index, schema, allowPrivate: allow_private === true };
    });
  }
}

/** Biểu ghi cũ chỉ ghi ISBN 10 số, nên hỏi cả hai dạng. */
function isbn10(isbn: string): string | null {
  if (!isbn.startsWith('978')) return null;
  const body = isbn.slice(3, 12);
  const check = (11 - ([...body].reduce((sum, digit, i) => sum + Number(digit) * (10 - i), 0) % 11)) % 11;
  return body + (check === 10 ? 'X' : check);
}
