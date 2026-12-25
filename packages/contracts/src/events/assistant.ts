/** Sự kiện của module assistant (docs/dac-ta/assistant.md, mục 7). Không có người hỏi, câu hỏi hay tài liệu nào. */
export interface AssistantEvents {
  /** subject: luôn là assistant/answers. `dropped`: số ý bị loại vì trích dẫn không kiểm được. `cost`: đồng, có thể lẻ, chỉ phần mô hình trả lời. */
  'vn.edu.unilib.assistant.answered.v1': {
    outcome: 'answered' | 'unknown';
    citations: number;
    dropped: number;
    cost: number;
  };
}
