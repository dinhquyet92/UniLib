/** Trả lời của POST /v1/assistant/cataloging/suggest (docs/dac-ta/assistant-ung-dung.md, mục 5). */
export type Suggestion =
  | {
    readonly status: 'suggested';
    readonly subjects: string[];
    readonly keywords: string[];
    readonly abstract: string | null;
    readonly basedOn: 'fulltext' | 'metadata';
    readonly pages: number;
  }
  | { readonly status: 'unknown' }
  | { readonly status: 'refused'; readonly reason: 'off' | 'person_budget' | 'school_budget' };

export const REFUSED: Record<Extract<Suggestion, { status: 'refused' }>['reason'], string> = {
  off: 'Trợ lý AI chưa được bật cho trường. Hãy nhờ quản trị trường.',
  person_budget: 'Bạn đã dùng hết hạn mức trợ lý AI hôm nay. Mai thử lại.',
  school_budget: 'Trường đã dùng hết hạn mức trợ lý AI hôm nay. Mai thử lại.',
};
