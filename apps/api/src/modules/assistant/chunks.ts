/** Đổi cách cắt đoạn thì tăng: worker cắt và tính vector lại từ đầu. */
export const CHUNKING = 1;
const SIZE = 1_200;
const OVERLAP = 150;

export interface Span {
  readonly start: number;
  readonly length: number;
}

/** Cắt một trang thành các đoạn gối nhau, ưu tiên cắt ở cuối câu rồi tới khoảng trắng. Trang ngắn là một đoạn. */
export function split(body: string): Span[] {
  const spans: Span[] = [];
  for (let start = 0; start < body.length; ) {
    let end = Math.min(body.length, start + SIZE);
    if (end < body.length) {
      const part = body.slice(start, end);
      const sentence = Math.max(...['. ', '.\n', '? ', '! ', '\n\n'].map((mark) => part.lastIndexOf(mark))) + 1;
      const space = part.search(/\s\S*$/);
      const cut = sentence > SIZE / 2 ? sentence : space > SIZE / 2 ? space : part.length;
      end = start + cut;
      if (isLowSurrogate(body, end)) end -= 1; // không cắt đôi một ký tự ngoài mặt phẳng cơ bản
    }
    if (body.slice(start, end).trim()) spans.push({ start, length: end - start });
    if (end >= body.length) break;
    // Lùi lại một ít cho câu nằm giữa hai đoạn, bắt đầu ở ranh giới từ.
    const back = end - OVERLAP;
    const word = body.slice(back, end).search(/\s\S/);
    start = word < 0 ? end : back + word + 1;
  }
  return spans;
}

const isLowSurrogate = (text: string, at: number) => /[\uDC00-\uDFFF]/.test(text.charAt(at));

export const cosine = (a: readonly number[], b: readonly number[]): number => {
  let [dot, left, right] = [0, 0, 0];
  for (let i = 0; i < a.length; i++) {
    const [x, y] = [a[i]!, b[i] ?? 0];
    dot += x * y;
    left += x * x;
    right += y * y;
  }
  return left && right ? dot / Math.sqrt(left * right) : 0;
};
