/**
 * Mẫu nhãn và thẻ là dữ liệu trong mã, không cấu hình theo trường (docs/dac-ta/ill-nhan-authority.md, mục 3.2).
 * Kích thước theo mm. Khổ A4 của hai mẫu giấy nhãn dán dùng cỡ phổ biến (65 ô 38,1×21,2 và 24 ô 70×36);
 * cần đối chiếu với giấy nhãn thật của thư viện, và có "Trang thử lề" để chỉnh lệch.
 */
export type LabelKind = 'item' | 'card';
export type Look = 'spine' | 'spine-tall' | 'barcode' | 'small' | 'wide' | 'card';

export interface Template {
  readonly id: string;
  readonly name: string;
  readonly kind: LabelKind;
  readonly look: Look;
  /** 'a4': nhiều ô trên một tờ. 'roll': cuộn hay tờ rời, mỗi nhãn một trang cỡ đúng bằng nhãn. */
  readonly sheet: 'a4' | 'roll';
  readonly page: { readonly w: number; readonly h: number };
  readonly cols: number;
  readonly rows: number;
  readonly cell: { readonly w: number; readonly h: number };
  readonly gap: { readonly x: number; readonly y: number };
  readonly margin: { readonly left: number; readonly top: number };
}

const A4 = { w: 210, h: 297 };
const roll = (id: string, name: string, kind: LabelKind, look: Look, w: number, h: number): Template => ({
  id, name, kind, look, sheet: 'roll', page: { w, h }, cols: 1, rows: 1, cell: { w, h }, gap: { x: 0, y: 0 }, margin: { left: 0, top: 0 },
});
/** Tờ A4 chia đều: lề hai bên và trên dưới là phần dư chia đôi. */
const grid = (id: string, name: string, look: Look, cols: number, rows: number, w: number, h: number, gapX: number, gapY: number): Template => ({
  id, name, kind: 'item', look, sheet: 'a4', page: A4, cols, rows, cell: { w, h }, gap: { x: gapX, y: gapY },
  margin: { left: round((A4.w - cols * w - (cols - 1) * gapX) / 2), top: round((A4.h - rows * h - (rows - 1) * gapY) / 2) },
});
const round = (value: number) => Math.round(value * 100) / 100;

export const TEMPLATES: readonly Template[] = [
  roll('spine-30x40', 'Nhãn gáy 30×40 mm (cuộn)', 'item', 'spine', 30, 40),
  roll('spine-20x50', 'Nhãn gáy 20×50 mm, chữ dọc (cuộn)', 'item', 'spine-tall', 20, 50),
  roll('barcode-38x25', 'Nhãn mã vạch 38×25 mm (cuộn)', 'item', 'barcode', 38, 25),
  grid('a4-65', 'A4, 65 ô 38,1×21,2 mm', 'small', 5, 13, 38.1, 21.2, 2.54, 0),
  grid('a4-24', 'A4, 24 ô 70×36 mm', 'wide', 3, 8, 70, 36, 0, 0),
  roll('card-cr80', 'Thẻ bạn đọc CR80 85,6×54 mm', 'card', 'card', 85.6, 54),
];

export const templateOf = (id: string | null | undefined, kind: LabelKind): Template =>
  TEMPLATES.find((template) => template.id === id && template.kind === kind) ?? TEMPLATES.find((template) => template.kind === kind)!;

export const perPage = (template: Template): number => template.cols * template.rows;

export interface Placed<T> { readonly item: T | null; readonly page: number; readonly col: number; readonly row: number; readonly slot: number }

/**
 * Xếp nhãn vào các ô. `start` (từ 1) là ô đầu tiên còn dùng được ở tờ đầu, để dùng nốt tờ nhãn đã bóc dở;
 * chỉ có nghĩa với khổ A4, cuộn thì bỏ qua. Trả về cả ô trống để bản xem trước vẽ đủ tờ.
 */
export function paginate<T>(template: Template, items: readonly T[], start = 1): Placed<T>[][] {
  const size = perPage(template);
  const skip = template.sheet === 'a4' ? Math.min(Math.max(Math.trunc(start) || 1, 1), size) - 1 : 0;
  const pages = Math.max(1, Math.ceil((skip + items.length) / size));
  return Array.from({ length: pages }, (_, page) =>
    Array.from({ length: size }, (_, slot) => {
      const at = page * size + slot - skip;
      return { item: items[at] ?? null, page, slot, col: slot % template.cols, row: Math.floor(slot / template.cols) };
    }));
}

/** Toạ độ góc trên trái của ô (mm), cộng độ lệch người dùng chỉnh cho máy in. */
export const cellOrigin = (template: Template, col: number, row: number, offset: { x: number; y: number }) => ({
  left: round(template.margin.left + col * (template.cell.w + template.gap.x) + offset.x),
  top: round(template.margin.top + row * (template.cell.h + template.gap.y) + offset.y),
});

/** Số gọi tách dòng theo dấu cách, không ép định dạng DDC hay Cutter. */
export const callLines = (callNumber: string | null): string[] => (callNumber ?? '').split(/\s+/).filter(Boolean);

/** Mã vạch ngắn nhất còn quét được: dưới mức này thì cảnh báo (module mm). */
export const MIN_MODULE_MM = 0.19;

/** Bề ngang (mm) mà mã vạch được dùng trong ô, để biết trước vạch có quá mảnh không. 0: mẫu không in mã vạch. */
export const barcodeWidthMm = (template: Template): number =>
  template.look === 'card' ? 45 : template.look === 'spine-tall' ? template.cell.w - 3 : template.cell.w - 3;
