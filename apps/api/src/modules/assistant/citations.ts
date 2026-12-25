import type { Claim, Source } from './public/provider.js';

const MIN_WORDS = 3;
/** Khoảng trắng và hoa thường khác nhau thì vẫn là cùng một câu: chữ trong PDF hay bị xuống dòng giữa câu. */
const plain = (text: string) => text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();

export interface Checked {
  readonly claims: readonly Claim[];
  /** Số ý bị bỏ vì không còn trích dẫn nào đúng. */
  readonly dropped: number;
}

/**
 * Giữ lại những trích dẫn máy kiểm được: mã đoạn có trong ngữ cảnh đã gửi, và câu chép nguyên văn có thật trong đúng đoạn đó. Ý
 * không còn trích dẫn nào thì bỏ, vì không chứng minh được là lấy từ tài liệu.
 */
export function verify(claims: readonly Claim[], sources: readonly Pick<Source, 'ref' | 'text'>[]): Checked {
  const texts = new Map(sources.map(({ ref, text }) => [ref, plain(text)]));
  const kept = claims.flatMap((claim) => {
    const seen = new Set<string>();
    const citations = claim.citations.filter(({ ref, quote }) => {
      const wanted = plain(quote);
      const key = `${ref} ${wanted}`;
      if (seen.has(key) || wanted.split(' ').length < MIN_WORDS || !texts.get(ref)?.includes(wanted)) return false;
      seen.add(key);
      return true;
    });
    return claim.text.trim() && citations.length ? [{ text: claim.text.trim(), citations }] : [];
  });
  return { claims: kept, dropped: claims.length - kept.length };
}
