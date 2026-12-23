/**
 * Câu SQL có tham số. Cách duy nhất để tạo là thẻ sql`...`, nên giá trị chèn vào
 * luôn thành $1, $2... Database chỉ nhận kiểu này, không nhận chuỗi ghép.
 */
export class Sql {
  private constructor(
    readonly text: string,
    readonly values: readonly unknown[],
  ) {}

  static tag(strings: TemplateStringsArray, ...values: unknown[]): Sql {
    // Gọi như hàm thường, sql(['...']), là đường lách để ghép chuỗi.
    if (!Array.isArray(strings) || !Object.isFrozen(strings) || !('raw' in strings)) {
      throw new TypeError('sql chỉ dùng được dưới dạng thẻ: sql`...`');
    }
    return new Sql(
      strings.reduce((text, part, i) => (i === 0 ? part : `${text}$${i}${part}`), ''),
      values,
    );
  }
}

export const sql = Sql.tag;
