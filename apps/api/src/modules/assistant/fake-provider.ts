import { fold } from '../discovery/public.js';
import { type AnswerRequest, AssistantProvider, type Claim, type RecommendRequest, type SuggestRequest } from './public/provider.js';

const DIMENSIONS = 512;
/** Từ quá phổ biến, không giúp phân biệt câu này với câu khác. So sau khi bỏ dấu. */
const COMMON = new Set(('la gi cua va cac nhung mot trong voi cho duoc co khong the nao nhu tu den khi neu thi ma o ve theo tai vi sao bao nhieu ' +
  'hay hoac de bi do nay kia day roi se da dang ai dau em toi hoi xin nhu nhat loai nam').split(' '));

/** Vài cặp từ đủ để thử đường ống "hỏi tiếng Việt, tìm tài liệu tiếng Anh". Không phải dịch. */
const GLOSSARY: readonly (readonly [string, string])[] = [
  ['cơ sở dữ liệu', 'database'], ['mạng máy tính', 'computer network'], ['học máy', 'machine learning'],
  ['trí tuệ nhân tạo', 'artificial intelligence'], ['tưới tiêu', 'irrigation'], ['an toàn thông tin', 'information security'],
];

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

  planCeiling(question: string): number {
    return chars(question) + 1;
  }
  /** Các từ đáng kể của câu hỏi, thêm bản tiếng Anh của những cụm có trong bảng. */
  async plan(question: string, _signal: AbortSignal) {
    const lower = question.normalize('NFC').toLowerCase();
    const translated = GLOSSARY.filter(([vietnamese]) => lower.includes(vietnamese)).map(([, english]) => english);
    const keywords = (lower.match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => !COMMON.has(fold(word))).join(' ');
    return { queries: [keywords, ...translated].filter(Boolean), cost: this.planCeiling(question) };
  }

  recommendCeiling({ question, sources, maxOutputTokens }: RecommendRequest): number {
    return chars(question, ...sources.map(({ text }) => text)) + maxOutputTokens / 100;
  }
  /** Nguồn nào có câu chứa từ của câu hỏi (hoặc bản tiếng Anh) thì nêu câu đó. */
  async recommend(request: RecommendRequest, _signal: AbortSignal): Promise<{ claims: readonly Claim[]; cost: number }> {
    const lower = request.question.normalize('NFC').toLowerCase();
    const wanted = new Set([...terms(request.question), ...GLOSSARY.filter(([v]) => lower.includes(v)).flatMap(([, e]) => terms(e))]);
    const claims = request.sources.flatMap(({ ref, text }) => {
      const [best] = sentences(text)
        .map((quote) => ({ quote, hits: [...new Set(terms(quote))].filter((word) => wanted.has(word)) }))
        .filter(({ hits }) => hits.length > 0)
        .sort((a, b) => b.hits.length - a.hits.length);
      return best ? [{ text: `Có nhắc tới: ${best.hits.join(', ')}.`, citations: [{ ref, quote: best.quote }] }] : [];
    });
    return { claims, cost: chars(request.question, ...request.sources.map(({ text }) => text)) + claims.length };
  }

  suggestCeiling({ title, text, maxOutputTokens }: SuggestRequest): number {
    return chars(title, text) + maxOutputTokens / 100;
  }
  /** Chủ đề: nhan đề và vài cụm hai tiếng lặp lại nhiều nhất. Tóm tắt: hai câu đầu. */
  async suggest(request: SuggestRequest, _signal: AbortSignal) {
    const counts = new Map<string, number>();
    for (const sentence of sentences(request.text.normalize('NFC').toLowerCase())) {
      const words = sentence.match(/[\p{L}]+/gu) ?? [];
      for (let n = 1; n < words.length; n++) {
        const [a, b] = [words[n - 1]!, words[n]!];
        if (COMMON.has(fold(a)) || COMMON.has(fold(b))) continue;
        counts.set(`${a} ${b}`, (counts.get(`${a} ${b}`) ?? 0) + 1);
      }
    }
    const repeated = [...counts].filter(([, count]) => count > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'vi'));
    const topics = [...new Set([request.title.trim(), ...repeated.slice(0, 4).map(([pair]) => pair)])].filter(Boolean);
    return { topics, abstract: sentences(request.text).slice(0, 2).join(' ') || null, cost: chars(request.title, request.text) + 1 };
  }
}

const sentences = (text: string) => (text.match(/[^.!?\n]+[.!?]?/g) ?? []).map((sentence) => sentence.trim()).filter(Boolean);
const chars = (...texts: readonly string[]) => texts.reduce((sum, text) => sum + text.length, 0) / 1_000;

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
