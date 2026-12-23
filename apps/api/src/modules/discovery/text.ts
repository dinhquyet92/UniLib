export interface Segment {
  readonly text: string;
  readonly match: boolean;
}

interface Token {
  readonly start: number;
  readonly end: number;
  readonly folded: string;
}

/** Chữ thường, bỏ dấu, đ thành d. Cho cùng kết quả với bộ lọc "folded" trong OpenSearch. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('đ', 'd');
}

function tokenize(text: string): Token[] {
  return [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    folded: fold(m[0]),
  }));
}

export function words(query: string): string[] {
  return [...new Set(tokenize(query.normalize('NFC')).map(({ folded }) => folded))];
}

/** Các đoạn khớp liền nhau gộp làm một: "mạng cảm biến", không phải ba mảnh rời. */
function runs(text: string, wanted: ReadonlySet<string>): { start: number; end: number; size: number }[] {
  const found: { start: number; end: number; size: number }[] = [];
  let open = false;
  for (const { start, end, folded } of tokenize(text)) {
    const last = found.at(-1);
    if (!wanted.has(folded)) open = false;
    else if (open && last && /^\s+$/.test(text.slice(last.end, start))) {
      last.end = end;
      last.size++;
    } else {
      found.push({ start, end, size: 1 });
      open = true;
    }
  }
  // Đã khớp được cụm thì bỏ các tiếng lẻ: tiếng Việt đơn âm tiết, tô "của" hay "một" chỉ gây rối.
  const best = Math.max(0, ...found.map(({ size }) => size));
  return best > 1 ? found.filter(({ size }) => size > 1) : found;
}

/** Trả từng đoạn chữ thay vì HTML, nên nhan đề chứa thẻ lạ cũng không thành mã chạy được. */
export function highlight(raw: string, query: readonly string[]): Segment[] {
  const text = raw.normalize('NFC');
  const segments: Segment[] = [];
  let at = 0;
  for (const { start, end } of runs(text, new Set(query))) {
    if (start > at) segments.push({ text: text.slice(at, start), match: false });
    segments.push({ text: text.slice(start, end), match: true });
    at = end;
  }
  if (at < text.length) segments.push({ text: text.slice(at), match: false });
  return segments;
}

/** Đoạn tóm tắt quanh chỗ khớp dài nhất; không khớp thì lấy phần đầu. */
export function snippet(raw: string, query: readonly string[], length = 220): Segment[] {
  const text = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (text.length <= length) return highlight(text, query);
  const best = runs(text, new Set(query)).reduce<{ start: number; size: number } | null>(
    (a, b) => (a && a.size >= b.size ? a : b),
    null,
  );
  let from = Math.min(Math.max(0, (best?.start ?? 0) - 60), text.length - length);
  // Lùi về ranh giới từ, trừ khi đoạn đó gần như không có dấu cách.
  const nextSpace = text.indexOf(' ', from);
  if (from > 0 && nextSpace >= 0 && nextSpace < from + 40) from = nextSpace + 1;
  let to = Math.min(text.length, from + length);
  const lastSpace = text.lastIndexOf(' ', to);
  if (to < text.length && lastSpace > to - 40) to = lastSpace;
  const cut = `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
  return highlight(cut, query);
}

/** Người dùng gõ không dấu: đoán dạng có dấu từ chính các nhan đề tìm thấy. */
export function accentedForm(query: string, titles: readonly string[]): string | null {
  const typed = tokenize(query.normalize('NFC'));
  const plain = typed.map(({ folded }) => folded).join(' ');
  if (typed.length < 2 || typed.map(({ start, end }) => query.normalize('NFC').slice(start, end).toLowerCase()).join(' ') !== plain) {
    return null; // đã gõ dấu
  }
  const counts = new Map<string, number>();
  for (const raw of titles) {
    const text = raw.normalize('NFC');
    const tokens = tokenize(text);
    for (let i = 0; i + typed.length <= tokens.length; i++) {
      const part = tokens.slice(i, i + typed.length);
      if (part.map(({ folded }) => folded).join(' ') !== plain) continue;
      const form = part.map(({ start, end }) => text.slice(start, end).toLowerCase()).join(' ');
      if (form !== plain) counts.set(form, (counts.get(form) ?? 0) + 1);
    }
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

/** Các dạng định danh có thể có của câu tìm: ISBN-10/13 bỏ gạch, ISSN, DOI, handle. */
export function identifierForms(query: string): string[] {
  const raw = query.trim().toLowerCase().replace(/^(https?:\/\/(dx\.)?(doi\.org|hdl\.handle\.net)\/|doi:|isbn:?|issn:?)\s*/, '');
  if (raw === '' || raw.length > 120) return [];
  const compact = raw.replace(/[\s-]/g, '');
  const forms = new Set([raw, compact]);
  if (/^\d{7}[\dx]$/.test(compact)) forms.add(`${compact.slice(0, 4)}-${compact.slice(4)}`);
  if (/^\d{9}[\dx]$/.test(compact)) {
    const body = `978${compact.slice(0, 9)}`;
    const sum = [...body].reduce((total, digit, i) => total + Number(digit) * (i % 2 ? 3 : 1), 0);
    forms.add(body + ((10 - (sum % 10)) % 10));
  }
  return [...forms];
}
