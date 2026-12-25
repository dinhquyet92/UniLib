/** Sự kiện của module catalog (docs/04-tich-hop.md, mục 4.6). Payload chỉ có mã: bên nhận đọc lại biểu ghi qua API. */
export interface CatalogEvents {
  /** subject: instances/<mã biểu ghi> */
  'vn.edu.unilib.instance.published.v1': { instanceId: string };
  /** subject: instances/<mã biểu ghi>. Chỉ phát khi biểu ghi đang công khai. */
  'vn.edu.unilib.instance.updated.v1': { instanceId: string };
  /** subject: instances/<mã biểu ghi> */
  'vn.edu.unilib.instance.withdrawn.v1': { instanceId: string };
}
