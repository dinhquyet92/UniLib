import { sql } from '../../database/sql.js';
import { declarePersonalData, EXPORT_LIMIT, iso, type EraseResult, type EraseScope, type Hold } from '../privacy/public/source.js';

type When = Date | string | null;

/**
 * Dữ liệu mượn trả của một bạn đọc (docs/dac-ta/phap-ly-vn.md, mục 3.1). Không trả tên nhân viên xử lý, lý do
 * nội bộ của thủ thư khi cho mượn vượt mức, hay mã máy trạm.
 */
export const circulationPersonalData = declarePersonalData({
  key: 'circulation',
  label: { vi: 'Mượn trả sách', en: 'Borrowing' },
  purpose: {
    vi: 'Cho mượn, trả, đặt trước sách in; tính phí quá hạn hay mất sách; chặn thẻ khi bị mất hoặc nghi ngờ lạm dụng.',
    en: 'Lending, returning and reserving print books; charging late or lost fees; blocking a card that is lost or misused.',
  },
  keep: {
    vi: 'Lượt mượn đã trả quá 90 ngày, khi bạn hết nợ, được ẩn danh (bỏ liên kết tới bạn) nếu bạn không bật giữ lịch sử mượn; bật thì giữ tới khi bạn tắt. Sách chưa trả, nợ phí và sổ phí được giữ cho tới khi xử lý xong. Đặt trước, thẻ bị chặn được giữ cùng tài khoản.',
    en: 'Loans returned more than 90 days ago, once you owe nothing, are anonymised (unlinked from you) unless you turned on keeping your history; if on, kept until you turn it off. Unreturned books, fees owed and the fee ledger are kept until settled. Reservations and card blocks are kept with your account.',
  },
  basis: 'service',
  tables: ['circulation.loan', 'circulation.hold', 'circulation.ledger', 'circulation.override', 'circulation.card_block'],
  export: async (tx, personId) => {
    const loans = await tx.query<{ title: string; barcode: string; library: Record<string, string>; checkedOutAt: When; dueAt: When; returnedAt: When; renewals: number }>(sql`
      SELECT repository.shown_title(i.tenant_id, i.id, i.title) AS title, it.barcode, l.name AS library, o.checked_out_at AS "checkedOutAt", o.due_at AS "dueAt", o.returned_at AS "returnedAt", o.renewals
        FROM circulation.loan o
        JOIN catalog.item it ON (it.tenant_id, it.id) = (o.tenant_id, o.item_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (it.tenant_id, it.instance_id)
        JOIN iam.library l ON (l.tenant_id, l.id) = (o.tenant_id, o.library_id)
       WHERE o.person_id = ${personId} ORDER BY o.checked_out_at DESC LIMIT ${EXPORT_LIMIT}`);
    const holds = await tx.query<{ title: string; library: Record<string, string>; state: string; placedAt: When; pickupUntil: When }>(sql`
      SELECT repository.shown_title(i.tenant_id, i.id, i.title) AS title, l.name AS library, h.state, h.placed_at AS "placedAt", h.pickup_until AS "pickupUntil"
        FROM circulation.hold h
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (h.tenant_id, h.instance_id)
        JOIN iam.library l ON (l.tenant_id, l.id) = (h.tenant_id, h.pickup_library)
       WHERE h.person_id = ${personId} ORDER BY h.placed_at DESC LIMIT ${EXPORT_LIMIT}`);
    const ledger = await tx.query<{ kind: string; amount: string; title: string | null; createdAt: When }>(sql`
      SELECT g.kind, g.amount, repository.shown_title(i.tenant_id, i.id, i.title) AS title, g.created_at AS "createdAt"
        FROM circulation.ledger g
        LEFT JOIN circulation.loan o ON (o.tenant_id, o.id) = (g.tenant_id, g.loan_id)
        LEFT JOIN catalog.item it ON (it.tenant_id, it.id) = (o.tenant_id, o.item_id)
        LEFT JOIN catalog.instance i ON (i.tenant_id, i.id) = (it.tenant_id, it.instance_id)
       WHERE g.person_id = ${personId} ORDER BY g.created_at DESC LIMIT ${EXPORT_LIMIT}`);
    const overrides = await tx.query<{ title: string; blocks: string[]; state: string; requestedAt: When; decidedAt: When }>(sql`
      SELECT repository.shown_title(i.tenant_id, i.id, i.title) AS title, v.blocks, v.state, v.requested_at AS "requestedAt", v.decided_at AS "decidedAt"
        FROM circulation.override v
        JOIN catalog.item it ON (it.tenant_id, it.id) = (v.tenant_id, v.item_id)
        JOIN catalog.instance i ON (i.tenant_id, i.id) = (it.tenant_id, it.instance_id)
       WHERE v.person_id = ${personId} ORDER BY v.requested_at DESC LIMIT ${EXPORT_LIMIT}`);
    const blocks = await tx.query<{ library: Record<string, string> | null; cardRetained: boolean; reason: string; createdAt: When; releasedAt: When }>(sql`
      SELECT l.name AS library, b.card_retained AS "cardRetained", b.reason, b.created_at AS "createdAt", b.released_at AS "releasedAt"
        FROM circulation.card_block b
        LEFT JOIN iam.library l ON (l.tenant_id, l.id) = (b.tenant_id, b.library_id)
       WHERE b.person_id = ${personId} ORDER BY b.created_at DESC LIMIT ${EXPORT_LIMIT}`);
    return {
      loan: loans.map((r) => ({ title: r.title, barcode: r.barcode, library: r.library, checkedOutAt: iso(r.checkedOutAt), dueAt: iso(r.dueAt), returnedAt: iso(r.returnedAt), renewals: r.renewals })),
      hold: holds.map((r) => ({ title: r.title, pickupLibrary: r.library, state: r.state, placedAt: iso(r.placedAt), pickupUntil: iso(r.pickupUntil) })),
      ledger: ledger.map((r) => ({ kind: r.kind, amountVnd: Number(r.amount), title: r.title, createdAt: iso(r.createdAt) })),
      override: overrides.map((r) => ({ title: r.title, blocks: r.blocks, state: r.state, requestedAt: iso(r.requestedAt), decidedAt: iso(r.decidedAt) })),
      card_block: blocks.map((r) => ({ library: r.library, cardRetained: r.cardRetained, reason: r.reason, createdAt: iso(r.createdAt), releasedAt: iso(r.releasedAt) })),
    };
  },
  holds: async (tx, personId) => {
    const out: Hold[] = [];
    const [{ n }] = (await tx.query<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM circulation.loan WHERE person_id = ${personId} AND returned_at IS NULL`)) as [{ n: number }];
    if (n > 0) out.push({ code: 'open_loans', message: { vi: `Còn ${n} cuốn sách chưa trả`, en: `${n} book(s) not yet returned` } });
    // Cùng quy ước với Desk.balance: dương là nợ, âm là đã trả hoặc miễn.
    const [{ sum }] = (await tx.query<{ sum: string }>(sql`
      SELECT coalesce(sum(amount), 0) AS sum FROM circulation.ledger WHERE person_id = ${personId}`)) as [{ sum: string }];
    const owed = Number(sum);
    if (owed > 0) {
      const vnd = owed.toLocaleString('vi-VN');
      out.push({ code: 'fee_balance', message: { vi: `Còn nợ phí ${vnd} đ`, en: `${vnd} VND in fees owed` } });
    }
    return out;
  },
  erase: async (tx, personId, scope: EraseScope): Promise<EraseResult> => {
    let anonymised = 0;
    let deleted = 0;
    if (scope === 'full') {
      // Lượt đã trả: bỏ liên kết tới người (CHECK chỉ cho NULL khi đã trả). Lượt chưa trả giữ nguyên.
      const [a] = await tx.query<{ n: number }>(sql`
        WITH u AS (UPDATE circulation.loan SET person_id = NULL
                    WHERE person_id = ${personId} AND returned_at IS NOT NULL RETURNING 1)
        SELECT count(*)::int AS n FROM u`);
      anonymised = a?.n ?? 0;
      const [d] = await tx.query<{ n: number }>(sql`
        WITH x AS (DELETE FROM circulation.hold WHERE person_id = ${personId} RETURNING 1)
        SELECT count(*)::int AS n FROM x`);
      deleted = d?.n ?? 0;
    }
    // Còn lại: lượt mượn (tuỳ chọn giữ lịch sử, hoặc chưa trả), sổ phí chỉ thêm, đề nghị vượt mức, thẻ bị chặn;
    // 'optional' không xoá gì nên đặt trước cũng còn.
    const [k] = await tx.query<{ n: number }>(sql`
      SELECT ((SELECT count(*) FROM circulation.loan WHERE person_id = ${personId})
            + (SELECT count(*) FROM circulation.hold WHERE person_id = ${personId})
            + (SELECT count(*) FROM circulation.ledger WHERE person_id = ${personId})
            + (SELECT count(*) FROM circulation.override WHERE person_id = ${personId})
            + (SELECT count(*) FROM circulation.card_block WHERE person_id = ${personId}))::int AS n`);
    return { deleted, anonymised, kept: k?.n ?? 0 };
  },
});
