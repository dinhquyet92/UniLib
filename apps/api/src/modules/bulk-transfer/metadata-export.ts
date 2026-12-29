import type { PackageRecord } from '../catalog/public/saf.js';
import { dublinCoreLines, FORMAT, xmlEscape } from './saf.js';

export type MetadataFormat = 'csv' | 'json' | 'xml';

/** Cột như tệp mẫu nhập bảng tính (docs/17, mục 17.4), thêm hai cột tra cứu. Vai trò dịch giả, cộng tác viên chỉ có ở JSON và gói SAF. */
const COLUMNS = ['nhan_de', 'phu_de', 'loai', 'tac_gia', 'nguoi_huong_dan', 'chu_bien', 'nam', 'ngon_ngu', 'nha_xuat_ban', 'isbn', 'issn', 'doi',
  'chu_de', 'tom_tat', 'tom_tat_en', 'khoa', 'bo_suu_tap', 'ma_nguon', 'handle'] as const;

/** Ô bắt đầu bằng ký tự mà bảng tính hiểu là công thức thì chặn lại bằng dấu nháy, như khuyến cáo chống CSV injection. */
const safe = (text: string) => (/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);
const cell = (text: string) => (/[",;\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);

export function metadataExport(records: readonly PackageRecord[], format: MetadataFormat, collection: string): { type: string; body: string } {
  if (format === 'json') {
    const body = JSON.stringify({
      format: `${FORMAT}-metadata`, collection, exportedAt: new Date().toISOString(),
      records: records.map(({ id, form, orgUnit, collections, handle }) => ({ id, ...form, orgUnit, collections, handle })),
    }, null, 2);
    return { type: 'application/json; charset=utf-8', body: `${body}\n` };
  }
  if (format === 'xml') {
    const items = records.map(({ id, form, handle }) =>
      `  <record id="${xmlEscape(id)}"${handle ? ` handle="${xmlEscape(handle)}"` : ''}>\n${dublinCoreLines(form).map((line) => `  ${line}`).join('\n')}\n  </record>`);
    return {
      type: 'application/xml; charset=utf-8',
      body: `<?xml version="1.0" encoding="UTF-8"?>\n<unilib_metadata format="${FORMAT}-metadata" collection="${xmlEscape(collection)}">\n${items.join('\n')}\n</unilib_metadata>\n`,
    };
  }
  const people = (form: PackageRecord['form'], role: string) => form.contributors.filter((c) => c.role === role).map(({ name }) => name).join('; ');
  const rows = records.map(({ id, form, orgUnit, collections, handle }) => [
    form.title, form.subtitle ?? '', form.kind, people(form, 'author'), people(form, 'advisor'), people(form, 'editor'),
    form.publishedYear === null ? '' : String(form.publishedYear), form.language, form.publisher ?? '', form.isbn.join('; '), form.issn.join('; '),
    form.doi.join('; '), form.subjects.join('; '), form.abstract.vi ?? '', form.abstract.en ?? '', orgUnit ?? '', collections.join('; '), id, handle ?? '',
  ]);
  const text = [COLUMNS as readonly string[], ...rows].map((row) => row.map((value) => cell(safe(value))).join(',')).join('\r\n');
  return { type: 'text/csv; charset=utf-8', body: `\ufeff${text}\r\n` };
}
