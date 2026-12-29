import { createHash } from 'node:crypto';
import { csv } from '../analytics/public/report-kit.js';
import { MarcError, type MarcRecord, toIso2709, toMarcXml } from '../catalog/public/marc.js';
import type { PackageRecord } from '../catalog/public/saf.js';
import { zip } from '../privacy/public/zip.js';

export const PACKAGE_FORMAT = 'unilib-goi-tvqg/1';
export interface FulltextFile { readonly name: string; readonly sha256: string; readonly bytes: number }
export interface PackageInput {
  readonly id: string;
  readonly name: string;
  readonly school: string;
  /** Ngày lập đợt, không phải ngày tải: cùng dữ liệu thì cùng một gói. */
  readonly createdAt: string;
  readonly records: readonly { readonly record: PackageRecord; readonly marc: MarcRecord; readonly fulltext: readonly FulltextFile[] }[];
}
export const KIND_LABELS: Readonly<Record<string, string>> = {
  book: 'Sách', textbook: 'Giáo trình', thesis: 'Khoá luận, luận văn, luận án', article: 'Bài báo', journal: 'Tạp chí', dataset: 'Bộ dữ liệu',
  audio: 'Âm thanh', video: 'Video', map: 'Bản đồ', learning_object: 'Học liệu điện tử', learning_resource: 'Học liệu', other: 'Khác',
};

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/**
 * Gói ZIP gửi tay: MARCXML, MARC 21 (ISO 2709), danh sách CSV và manifest.json có SHA-256. Hàm thuần và ra đúng từng byte với cùng đầu
 * vào, nhờ vậy băm lại được để biết gói tải lần sau có còn là gói đã gửi. Toàn văn KHÔNG nằm trong ZIP: worker chép ra thư mục riêng,
 * manifest chỉ ghi tên và SHA-256.
 */
export function buildPackage({ records, ...about }: PackageInput): { data: Buffer; sha256: string } {
  const binary: Buffer[] = [];
  const onlyXml: string[] = [];
  for (const { record, marc } of records) {
    try {
      binary.push(toIso2709(marc));
    } catch (error) {
      if (!(error instanceof MarcError)) throw error;
      onlyXml.push(record.id); // vượt giới hạn độ dài của ISO 2709, vẫn có trong MARCXML
    }
  }
  const list = csv([
    ['STT', 'Mã biểu ghi', 'Handle', 'Nhan đề', 'Tác giả', 'Năm', 'Loại', 'Ngôn ngữ', 'Nhà xuất bản', 'Số tệp toàn văn'],
    ...records.map(({ record: { id, handle, form }, fulltext }, index) => [
      index + 1, id, handle, [form.title, form.subtitle].filter(Boolean).join(' : '), form.contributors.map(({ name }) => name).join('; '),
      form.publishedYear, KIND_LABELS[form.kind] ?? form.kind, form.language, form.publisher, fulltext.length,
    ]),
  ]);
  const files = [
    { name: 'marc21.xml', data: Buffer.from(toMarcXml(records.map(({ marc }) => marc)), 'utf8'), records: records.length },
    { name: 'marc21.mrc', data: Buffer.concat(binary), records: binary.length },
    { name: 'danh-sach.csv', data: Buffer.from(list, 'utf8'), records: records.length },
  ];
  const manifest = {
    format: PACKAGE_FORMAT, ...about, records: records.length,
    files: files.map(({ name, data, records }) => ({ name, bytes: data.length, sha256: sha256(data), records })),
    missingFromIso2709: onlyXml,
    fulltext: records.filter(({ fulltext }) => fulltext.length).map(({ record, fulltext }) => ({ instanceId: record.id, files: fulltext })),
    note: 'Định dạng do trường đề xuất, chưa có yêu cầu kỹ thuật chính thức của Thư viện Quốc gia. Toàn văn (nếu có) gửi riêng, đối chiếu bằng SHA-256.',
  };
  const data = zip([...files.map(({ name, data }) => ({ name, data })), { name: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8') }]);
  return { data, sha256: sha256(data) };
}
