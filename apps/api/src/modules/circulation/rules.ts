/** Một dòng luật mượn (circulation.rule). Cột null nghĩa là "mọi". */
export interface Rule {
  readonly id?: string;
  readonly libraryId: string | null;
  readonly affiliation: string | null;
  readonly loanType: string | null;
  readonly priority: number;
  readonly maxLoans: number;
  readonly loanDays: number;
  readonly maxRenewals: number;
  readonly finePerDay: number;
  readonly fineCap: number | null;
  readonly maxHolds: number;
  readonly holdPickupDays: number;
  readonly maxDebt: number;
  readonly lostFee: number;
  /** Nhắc trước hạn mấy ngày; 0 là không nhắc. */
  readonly remindDays: number;
}

export const AFFILIATIONS = ['undergraduate', 'postgraduate', 'lecturer', 'staff', 'alumni', 'guest'] as const;
export const LOAN_TYPES = ['standard', 'short', 'reference'] as const;

const specificity = (rule: Rule) => [rule.libraryId, rule.affiliation, rule.loanType].filter((v) => v !== null).length;

/**
 * Luật cho một lượt mượn (docs/14-muon-tra.md, mục 14.2): mỗi nhóm của bạn đọc chọn dòng khớp có priority lớn nhất,
 * hoà thì dòng cụ thể hơn. Người có nhiều nhóm thì lấy luật rộng nhất trong các luật đó. null: không có luật.
 */
export function pickRule(
  rules: readonly Rule[],
  at: { readonly libraryId: string; readonly affiliations: readonly string[]; readonly loanType: string },
): Rule | null {
  const winners = at.affiliations.flatMap((kind) => {
    const best = rules
      .filter((r) => (r.libraryId === null || r.libraryId === at.libraryId)
        && (r.affiliation === null || r.affiliation === kind)
        && (r.loanType === null || r.loanType === at.loanType))
      .sort((x, y) => y.priority - x.priority || specificity(y) - specificity(x))[0];
    return best ? [best] : [];
  });
  return winners.sort((x, y) => y.maxLoans - x.maxLoans || y.loanDays - x.loanDays || y.maxRenewals - x.maxRenewals)[0] ?? null;
}

/** Tiền phạt quá hạn cho một lượt mượn: số ngày trễ nhân mức phạt, không quá trần. */
export function fineFor(daysLate: number, rule: Pick<Rule, 'finePerDay' | 'fineCap'>): number {
  if (daysLate <= 0) return 0;
  const fine = daysLate * rule.finePerDay;
  return rule.fineCap === null ? fine : Math.min(fine, rule.fineCap);
}

/** Bộ luật mặc định đề xuất khi trường chưa gửi quy chế. Chỉ là giả định, trường sửa trên màn hình "Luật mượn". */
export const SUGGESTED_RULES: readonly Omit<Rule, 'id' | 'libraryId'>[] = [
  { affiliation: null, loanType: null, priority: 10, maxLoans: 5, loanDays: 14, maxRenewals: 2, finePerDay: 2000, fineCap: 100_000, maxHolds: 5, holdPickupDays: 3, maxDebt: 0, lostFee: 0, remindDays: 2 },
  { affiliation: 'postgraduate', loanType: null, priority: 20, maxLoans: 10, loanDays: 30, maxRenewals: 2, finePerDay: 2000, fineCap: 100_000, maxHolds: 5, holdPickupDays: 3, maxDebt: 0, lostFee: 0, remindDays: 2 },
  { affiliation: 'lecturer', loanType: null, priority: 20, maxLoans: 15, loanDays: 60, maxRenewals: 3, finePerDay: 2000, fineCap: 100_000, maxHolds: 10, holdPickupDays: 3, maxDebt: 0, lostFee: 0, remindDays: 2 },
  { affiliation: null, loanType: 'short', priority: 30, maxLoans: 5, loanDays: 3, maxRenewals: 1, finePerDay: 5000, fineCap: 100_000, maxHolds: 5, holdPickupDays: 2, maxDebt: 0, lostFee: 0, remindDays: 2 },
  { affiliation: null, loanType: 'reference', priority: 40, maxLoans: 0, loanDays: 0, maxRenewals: 0, finePerDay: 0, fineCap: null, maxHolds: 0, holdPickupDays: 1, maxDebt: 0, lostFee: 0, remindDays: 2 },
];
