/** Mã nộp phí (docs/dac-ta/payment.md, mục 2): tiền tố + 7 ký tự ngẫu nhiên + 1 ký tự kiểm tra. */
import { randomInt } from 'node:crypto';

/** 31 ký tự, bỏ 0 1 I L O. Số nguyên tố nên ký tự kiểm tra bắt được mọi lỗi sai một ký tự và đảo hai ký tự liền nhau. */
export const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const BODY = 7;
export const CODE_LENGTH = BODY + 1;

const checkOf = (body: string) =>
  ALPHABET[[...body].reduce((sum, char, i) => sum + ALPHABET.indexOf(char) * (i + 1), 0) % ALPHABET.length]!;

export function newCode(prefix: string): string {
  const body = Array.from({ length: BODY }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return prefix + body + checkOf(body);
}

/**
 * Các mã nộp phí có trong nội dung chuyển khoản. Ngân hàng hay thêm chữ, chèn hoặc bỏ dấu cách, đổi hoa thường,
 * nên bỏ hết ký tự ngăn cách rồi dò từng tiền tố. Ký tự kiểm tra loại chuỗi trùng ngẫu nhiên.
 */
export function codesIn(content: string, prefixes: readonly string[]): string[] {
  const text = content.normalize('NFKD').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const found = new Set<string>();
  for (const prefix of prefixes) {
    for (let at = text.indexOf(prefix); at >= 0; at = text.indexOf(prefix, at + 1)) {
      const code = text.slice(at + prefix.length, at + prefix.length + CODE_LENGTH);
      if (code.length === CODE_LENGTH && [...code].every((c) => ALPHABET.includes(c)) && checkOf(code.slice(0, BODY)) === code[BODY]) {
        found.add(prefix + code);
      }
    }
  }
  return [...found];
}
