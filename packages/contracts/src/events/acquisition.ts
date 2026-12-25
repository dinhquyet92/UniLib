/** Sự kiện của module acquisition (docs/dac-ta/acquisition.md, mục 5). Số tiền là đồng, số nguyên. Không có nhan đề sách. */
export interface AcquisitionEvents {
  /** subject: orders/<mã đơn>. Phát mỗi đợt nhận. */
  'vn.edu.unilib.order.received.v1': {
    orderId: string;
    requestId: string;
    unitCode: string;
    quantity: number;
    amount: number;
    instanceId: string;
  };
}
