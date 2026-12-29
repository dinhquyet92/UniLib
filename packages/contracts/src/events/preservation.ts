/** Sự kiện của module preservation (docs/dac-ta/bao-quan-thong-ke.md, mục 3.1). */
export interface PreservationEvents {
  /**
   * subject: files/<mã tệp>. Phát khi một tệp original hoặc reading được xác nhận hỏng (sau lần kiểm lại). Chỉ có mã và loại
   * lỗi: không nhan đề, không đường dẫn hay khoá trong kho tệp.
   */
  'vn.edu.unilib.file.fixity_failed.v1': {
    fileId: string;
    objectId: string;
    role: 'original' | 'reading';
    /** mismatch: băm khác; missing: không còn tệp trong kho. */
    kind: 'mismatch' | 'missing';
  };
}
