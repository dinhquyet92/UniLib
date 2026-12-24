import type { Principal } from '../../auth/public.js';
import type { Segment } from './text.js';

/** Một tài liệu khớp trong nội dung, kèm đoạn trích ở trang khớp nhất. */
export interface InText {
  readonly objectId: string;
  readonly page: number;
  /** Số trang có từ cần tìm. */
  readonly pages: number;
  readonly excerpt: readonly Segment[];
}

/** Kết quả tìm trong nội dung cho một câu tìm. ids xếp theo độ khớp, tốt nhất trước. */
export interface TextMatches {
  readonly ids: readonly string[];
  /** Chỉ gọi cho những tài liệu sắp hiện ra; quyền đọc được kiểm lại ở đây. */
  excerpts(shown: readonly string[]): Promise<ReadonlyMap<string, InText>>;
}

export interface TextMatcher {
  /**
   * null: không có gì khớp, hoặc trường chưa có chỉ mục trang. Lỗi của OpenSearch thì ném ra: SearchService
   * coi như OpenSearch hỏng, chuyển sang chế độ đơn giản và tính vào bộ ngắt như mọi câu khác.
   */
  match(q: string, viewer: Principal | null): Promise<TextMatches | null>;
}

/**
 * Chỗ cắm cho tìm toàn văn (modules/fulltext). Module đó phụ thuộc discovery chứ không ngược lại,
 * nên discovery chạy bình thường khi không có nó.
 */
export class SearchExtensions {
  private matcher: TextMatcher | null = null;

  use(matcher: TextMatcher): void {
    this.matcher = matcher;
  }

  match(q: string, viewer: Principal | null): Promise<TextMatches | null> {
    return this.matcher ? this.matcher.match(q, viewer) : Promise.resolve(null);
  }
}
