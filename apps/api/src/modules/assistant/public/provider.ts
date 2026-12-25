/** Đoạn văn gửi cho mô hình. Đã lọc quyền; `text` là dữ liệu, không phải chỉ dẫn. */
export interface Source {
  /** Mã ngắn để mô hình trích dẫn, chỉ có nghĩa trong một lần hỏi. */
  readonly ref: string;
  readonly title: string;
  readonly page: number;
  readonly text: string;
}

export interface AnswerRequest {
  readonly question: string;
  readonly sources: readonly Source[];
  readonly maxOutputTokens: number;
}

/** Một ý của câu trả lời. Mỗi trích dẫn kèm một câu chép nguyên văn từ đoạn đó, để máy kiểm được. */
export interface Claim {
  readonly text: string;
  readonly citations: readonly { readonly ref: string; readonly quote: string }[];
}

/**
 * Cổng tới nhà cung cấp mô hình (docs/dac-ta/assistant.md, mục 8). Lớp kế thừa lo giá, câu lệnh và định dạng riêng của nhà cung
 * cấp. Nó không nhận mã trường hay mã người hỏi, và cũng không được ghi nội dung nhận được vào nhật ký.
 * Chi phí tính bằng đồng, có thể lẻ. Hai hàm `...Ceiling` báo trước mức cao nhất có thể, để giữ hạn mức trước khi gọi.
 */
export abstract class AssistantProvider {
  /** Tên cho người quản lý đọc. */
  abstract readonly name: string;
  abstract readonly embedding: {
    /** Đổi mô hình hay số chiều thì đổi tên: toàn bộ vector sẽ được tính lại. */
    readonly model: string;
    readonly dimensions: number;
    /** Độ giống cosine thấp nhất để coi một đoạn là có liên quan tới câu hỏi. Mỗi mô hình một ngưỡng. */
    readonly minSimilarity: number;
  };

  abstract embedCeiling(texts: readonly string[]): number;
  abstract embed(texts: readonly string[], kind: 'document' | 'question', signal: AbortSignal): Promise<{ readonly vectors: readonly (readonly number[])[]; readonly cost: number }>;

  abstract answerCeiling(request: AnswerRequest): number;
  /** Không trả lời được từ các đoạn đã cho thì trả về danh sách ý rỗng. */
  abstract answer(request: AnswerRequest, signal: AbortSignal): Promise<{ readonly claims: readonly Claim[]; readonly cost: number }>;
}
