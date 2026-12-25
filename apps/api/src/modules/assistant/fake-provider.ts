import { fold } from '../discovery/public.js';
import { type AnswerRequest, AssistantProvider, type Claim } from './public/provider.js';

const DIMENSIONS = 512;
/** Từ quá phổ biến, không giúp phân biệt câu này với câu khác. So sau khi bỏ dấu. */
const COMMON = new Set(('la gi cua va cac nhung mot trong voi cho duoc co khong the nao nhu tu den khi neu thi ma o ve theo tai vi sao bao nhieu ' +
  'hay hoac de bi do nay kia day roi se da dang ai dau em toi hoi xin nhu nhat loai nam').split(' '));

const terms = (text: string) => (fold(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !COMMON.has(word));

/**
 * Nhà cung cấp giả: chạy tại chỗ, không gọi ra ngoài, cùng đầu vào thì cùng kết quả. So từ chứ không hiểu nghĩa, nên chỉ để thử đường
 * ống trên máy phát triển và trong bài thử, không nói lên chất lượng của mô hình thật.
 */
export class FakeProvider extends AssistantProvider {
  readonly name: string = 'Bản giả (máy phát triển)';
  readonly embedding = { model: 'gia-lap-1', dimensions: DIMENSIONS, minSimilarity: 0.12 };

  // Giá bịa, để hạn mức có thứ mà đếm: 1 đồng mỗi 1.000 ký tự đưa vào, 1 đồng mỗi 100 token trả ra.
  embedCeiling(texts: readonly string[]): number {
    return texts.reduce((sum, text) => sum + text.length, 0) / 1_000;
  }
  async embed(texts: readonly string[], _kind: 'document' | 'question', _signal: AbortSignal) {
    return { vectors: texts.map(vector), cost: this.embedCeiling(texts) };
  }

  answerCeiling({ question, sources, maxOutputTokens }: AnswerRequest): number {
    return this.embedCeiling([question, ...sources.map(({ text }) => text)]) + maxOutputTokens / 100;
  }
  /** Chép lại câu khớp nhất, nếu có ít nhất hai phần ba số từ đáng kể của câu hỏi. Bằng nhau thì lấy ở đoạn đứng trước. */
  async answer(request: AnswerRequest, _signal: AbortSignal): Promise<{ claims: readonly Claim[]; cost: number }> {
    const wanted = new Set(terms(request.question));
    const best = request.sources
      .flatMap(({ ref, text }) => (text.match(/[^.!?\n]+[.!?]?/g) ?? []).map((sentence) => {
        const own = new Set(terms(sentence));
        return { ref, quote: sentence.trim(), share: [...wanted].filter((word) => own.has(word)).length / Math.max(1, wanted.size) };
      }))
      .filter(({ share }) => share >= 2 / 3)
      .sort((a, b) => b.share - a.share)
      .slice(0, 1);
    return {
      claims: best.map(({ ref, quote }) => ({ text: quote, citations: [{ ref, quote }] })),
      cost: this.embedCeiling([request.question, ...request.sources.map(({ text }) => text)]) + best.length,
    };
  }
}

/** Mỗi từ và mỗi cặp từ liền nhau rơi vào một ô theo mã băm, rồi chuẩn hoá độ dài. */
function vector(text: string): number[] {
  const cells = new Array<number>(DIMENSIONS).fill(0);
  const words = terms(text);
  const add = (key: string, weight: number) => {
    let hash = 2166136261;
    for (const char of key) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
    cells[(hash >>> 0) % DIMENSIONS]! += weight;
  };
  words.forEach((word, n) => {
    add(word, 1);
    if (n) add(`${words[n - 1]} ${word}`, 1);
  });
  const length = Math.hypot(...cells);
  return length ? cells.map((cell) => cell / length) : cells.map((_, n) => (n === 0 ? 1 : 0));
}
