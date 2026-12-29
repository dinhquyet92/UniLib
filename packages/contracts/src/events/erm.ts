/** Sự kiện của ERM: hợp đồng CSDL (docs/dac-ta/ill-nhan-authority.md, mục 3.4.2). Không mang tên hợp đồng hay nhà cung cấp. */
export interface ErmEvents {
  /** subject: licences/<mã>. Mỗi hợp đồng phát một lần khi còn không quá số ngày báo trước. `endsOn` dạng yyyy-mm-dd. */
  'vn.edu.unilib.eresource.licence_expiring.v1': { licenceId: string; endsOn: string; daysLeft: number };
  /** subject: agreements/<mã>. Mỗi thoả thuận phát một lần khi hạn báo huỷ còn không quá 30 ngày. */
  'vn.edu.unilib.eresource.cancel_by.v1': { agreementId: string; resourceId: string; cancelBy: string; daysLeft: number };
}
