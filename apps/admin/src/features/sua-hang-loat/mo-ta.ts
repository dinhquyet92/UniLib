import { KINDS, LANGUAGES } from '../../lib/cataloging';
import { type Collection, FIELD_LABELS, type Operation, TEXT_FIELDS } from './types';

export const collectionName = (id: string | undefined, collections: readonly Collection[]) => {
  const found = collections.find((collection) => collection.id === id);
  return found ? `${found.name.vi ?? found.code} (${found.code})` : 'bộ sưu tập đã xoá';
};

/** Một thao tác thành một câu, để đọc lại ở xem trước và lịch sử. */
export function describeOperation(op: Operation, collections: readonly Collection[]): string {
  switch (op.type) {
    case 'add_subject': return `Thêm đề mục “${op.label}”`;
    case 'remove_subject': return `Bỏ đề mục “${op.label}”`;
    case 'add_collection': return `Thêm vào ${collectionName(op.collectionId, collections)}`;
    case 'remove_collection': return `Bỏ khỏi ${collectionName(op.collectionId, collections)}`;
    case 'set_collection': return `Chuyển sang đúng một bộ sưu tập: ${collectionName(op.collectionId, collections)}`;
    case 'set_language': return `Đặt ngôn ngữ: ${LANGUAGES[String(op.value)] ?? op.value}`;
    case 'set_publisher': return op.value ? `Đặt nhà xuất bản: ${op.value}` : 'Xoá nhà xuất bản';
    case 'set_year': return op.value ? `Đặt năm xuất bản: ${op.value}` : 'Xoá năm xuất bản';
    case 'replace_text': return `Trong ${(TEXT_FIELDS[op.field ?? ''] ?? '').toLowerCase()}: thay “${op.find}” bằng “${op.replace || '(để trống)'}”`;
    case 'set_kind': return `Đổi loại ${KINDS[op.from ?? ''] ?? op.from} thành ${KINDS[op.to ?? ''] ?? op.to}`;
  }
}

/** Giá trị của một trường ở bảng trước/sau. */
export function showValue(field: string, value: unknown, collections: readonly Collection[]): string {
  if (value === null || value === undefined || value === '') return '(trống)';
  if (field === 'collections') return (value as string[]).map((id) => collectionName(id, collections)).join('; ') || '(trống)';
  if (field === 'subjects') return (value as string[]).join('; ') || '(trống)';
  if (field === 'kind') return KINDS[value as string] ?? String(value);
  if (field === 'language') return LANGUAGES[value as string] ?? String(value);
  if (field === 'abstract') {
    const { vi, en } = value as { vi: string | null; en: string | null };
    const text = [vi, en].filter(Boolean).join(' / ');
    return text ? (text.length > 120 ? `${text.slice(0, 120)}…` : text) : '(trống)';
  }
  return String(value);
}
export const fieldLabel = (field: string) => FIELD_LABELS[field] ?? field;
