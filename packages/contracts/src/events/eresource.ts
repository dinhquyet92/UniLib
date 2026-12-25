/** Sự kiện của module eresource (docs/dac-ta/eresource.md, mục 4). */
export interface EresourceEvents {
  /** subject: eresources/<mã cơ sở dữ liệu>. Mỗi hợp đồng phát một lần. `endsOn` dạng yyyy-mm-dd. */
  'vn.edu.unilib.eresource.expiring.v1': { resourceId: string; endsOn: string; daysLeft: number };
}
