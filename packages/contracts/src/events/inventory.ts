/** Sự kiện của module inventory (docs/dac-ta/inventory.md, mục 5). */
export interface InventoryEvents {
  /** subject: inventory/<mã đợt>. Chỉ phát khi chốt đợt mà có chênh lệch. counts: số bản theo từng loại chênh lệch. */
  'vn.edu.unilib.inventory.discrepancy.v1': { libraryId: string; counts: Record<string, number> };
}
