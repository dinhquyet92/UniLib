/** Sự kiện của module sis (docs/dac-ta/sis.md). */
export interface SisEvents {
  /**
   * subject: patrons/<mã hồ sơ>. Chỉ phát khi chuyển giữa còn nợ và không nợ. Số cuốn, số tiền thì hỏi
   * GET /v1/patrons/{personCode}/clearance. `personId` là mã nội bộ, webhook bỏ đi.
   */
  'vn.edu.unilib.clearance.changed.v1': { personId: string; personCode: string; clear: boolean };
}
