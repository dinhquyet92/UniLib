import { BASES, type Choice, choiceOf, CHOICES, GROUPS, type OnlineSection, type PolicySettings, shiftDay, whoReads } from '../lib/online';
import { Field, Options } from './field';

/** Ô nhập giữ nguyên điều thủ thư chọn; chỉ đổi sang kiểu của API khi gửi. */
export interface PolicyDraft {
  choice: Choice; basis: string; licenceName: string; limit: string; from: string; lastDay: string; embargo: string;
  someGroups: boolean; groups: string[]; onsite: boolean; ai: boolean; offline: boolean;
}
export const draftOf = (settings: PolicySettings | null, today: string): PolicyDraft => ({
  choice: choiceOf(settings), basis: settings?.basis ?? '', licenceName: settings?.licenceName ?? '', limit: settings?.concurrentLimit?.toString() ?? '',
  from: settings?.validFrom ?? today, lastDay: settings?.validUntil ? shiftDay(settings.validUntil, -1) : '', embargo: settings?.embargoUntil ?? '',
  someGroups: Boolean(settings?.affiliations), groups: [...(settings?.affiliations ?? [])], onsite: settings?.onsiteOnly ?? false,
  ai: settings?.allowAi ?? false, offline: settings?.offlineAllowed ?? false,
});
/** "Chưa cho ai đọc" không gửi gì thêm: API chỉ ngừng cho đọc và giữ nguyên giấy phép đã khai. */
export function toPolicy(draft: PolicyDraft, saved: PolicySettings | null): PolicySettings | { level: 'closed' } {
  if (draft.choice === 'closed') return { level: 'closed' };
  const same = draft.choice === choiceOf(saved) ? saved : null;
  return {
    level: same?.level ?? ({ loan: 'controlled_loan', online: 'read_online', download: 'authenticated', open: 'open' } as const)[draft.choice],
    allowDownload: same?.allowDownload ?? draft.choice === 'download',
    concurrentLimit: draft.choice !== 'loan' || !draft.limit.trim() ? null : /^\d+$/.test(draft.limit.trim()) ? Number(draft.limit) : 0, // 0: để API báo sai
    licenceName: draft.licenceName, basis: draft.basis, validFrom: draft.from,
    validUntil: draft.lastDay && shiftDay(draft.lastDay, 1), affiliations: draft.someGroups ? draft.groups : null,
    onsiteOnly: draft.onsite, embargoUntil: draft.embargo || null, allowAi: draft.ai,
    offlineAllowed: draft.offline,
  };
}

/** Quyền đọc bằng lời thường, kèm câu xem trước "ai đọc được". */
export function PolicyFields({ prefix, draft, saved, errors, section, published, courses, recordId, onChange }: {
  prefix: string; draft: PolicyDraft; saved: PolicySettings | null; errors: Record<string, string>; section: OnlineSection;
  published: boolean; courses?: number | null; recordId?: string; onChange: (change: Partial<PolicyDraft>) => void;
}) {
  const policy = toPolicy(draft, saved);
  const preview = whoReads(policy.level === 'closed' ? null : (policy as PolicySettings), { ...section, published, courses });
  return (
    <>
      <fieldset className="choices">
        <legend>Ai được đọc</legend>
        {Object.entries(CHOICES).map(([value, { label, hint }]) => (
          <label key={value}>
            <input type="radio" name={`${prefix}-muc`} checked={draft.choice === value} onChange={() => onChange({ choice: value as Choice })} />
            <span><strong>{label}</strong><span>{hint}</span></span>
          </label>
        ))}
        {errors.level && <p className="error">{errors.level}</p>}
      </fieldset>
      {draft.choice !== 'closed' && (
        <div className="grid">
          {draft.choice === 'loan' && (
            <Field id={`${prefix}-so-nguoi`} label="Số người đọc cùng lúc" error={errors.concurrentLimit} hint="Thường bằng số bản mà giấy phép cho dùng.">
              {(aria) => <input {...aria} value={draft.limit} inputMode="numeric" maxLength={6} autoComplete="off" onChange={(e) => onChange({ limit: e.target.value })} />}
            </Field>
          )}
          <Field id={`${prefix}-can-cu`} label="Vì sao trường được cho đọc" error={errors.basis}>
            {(aria) => (
              <select {...aria} value={draft.basis} onChange={(e) => onChange({ basis: e.target.value })}>
                <option value="" disabled>Chọn căn cứ bản quyền</option>
                <Options from={BASES} />
              </select>
            )}
          </Field>
          {draft.basis === 'statutory_exception' && (
            <p className="full notice">
              Chỉ mở được khi tài liệu có căn cứ liên thông thư viện đã duyệt, và chỉ ở mức “{CHOICES.loan.label}”. Khai ở mục{' '}
              <a href={`/ngoai-le-ban-quyen${recordId ? `?bieu-ghi=${recordId}` : ''}`} target="_blank" rel="noopener">Ngoại lệ bản quyền (mở thẻ mới)</a>.
            </p>
          )}
          <Field id={`${prefix}-giay-phep`} label="Tên giấy phép hoặc số hợp đồng" error={errors.licenceName}>
            {(aria) => <input {...aria} value={draft.licenceName} maxLength={300} autoComplete="off" onChange={(e) => onChange({ licenceName: e.target.value })} />}
          </Field>
          <Field id={`${prefix}-tu`} label="Có hiệu lực từ ngày" error={errors.validFrom}>
            {(aria) => <input {...aria} type="date" value={draft.from} onChange={(e) => onChange({ from: e.target.value })} />}
          </Field>
          <Field id={`${prefix}-den`} label="Đến hết ngày" error={errors.validUntil} hint="Để trống nếu không có thời hạn.">
            {(aria) => <input {...aria} type="date" value={draft.lastDay} onChange={(e) => onChange({ lastDay: e.target.value })} />}
          </Field>
          <Field id={`${prefix}-embargo`} label="Chưa cho đọc trước ngày" error={errors.embargoUntil} hint="Khi tác giả hoặc nhà xuất bản yêu cầu chờ. Để trống nếu không cần.">
            {(aria) => <input {...aria} type="date" value={draft.embargo} onChange={(e) => onChange({ embargo: e.target.value })} />}
          </Field>
          <div className="full checks">
            <label><input type="checkbox" checked={draft.someGroups} onChange={(e) => onChange({ someGroups: e.target.checked })} />Chỉ cho một số nhóm đọc</label>
            {draft.someGroups && (
              <fieldset className="series" tabIndex={-1} aria-invalid={errors.affiliations ? true : undefined} aria-describedby={errors.affiliations && `${prefix}-nhom-loi`}>
                <legend>Nhóm được đọc</legend>
                {Object.entries(GROUPS).map(([group, name]) => (
                  <label key={group}>
                    <input type="checkbox" checked={draft.groups.includes(group)}
                      onChange={(e) => onChange({ groups: e.target.checked ? [...draft.groups, group] : draft.groups.filter((other) => other !== group) })} />{name}
                  </label>
                ))}
              </fieldset>
            )}
            {errors.affiliations && <p className="error" id={`${prefix}-nhom-loi`}>{errors.affiliations}</p>}
            <label><input type="checkbox" checked={draft.onsite} onChange={(e) => onChange({ onsite: e.target.checked })} />Chỉ đọc khi đang dùng mạng của thư viện</label>
            <label><input type="checkbox" checked={draft.ai} aria-describedby={`${prefix}-ai-y`} onChange={(e) => onChange({ ai: e.target.checked })} />Cho trợ lý AI dùng nội dung (giấy phép cho phép)</label>
            <p className="hint" id={`${prefix}-ai-y`}>
              Nội dung được gửi tới nhà cung cấp mô hình. Chỉ có tác dụng khi bạn đọc đọc được trên trang, không giới hạn số người và không bắt đọc tại chỗ.
            </p>
            {(draft.choice === 'online' || draft.choice === 'loan') && (
              <>
              <label><input type="checkbox" checked={draft.offline} aria-describedby={`${prefix}-offline-y`} onChange={(e) => onChange({ offline: e.target.checked })} />Cho bạn đọc lưu đệm mã hoá trên máy để đọc lại nhanh (đọc offline)</label>
              <p className="hint" id={`${prefix}-offline-y`}>
                Chỉ có tác dụng với tài liệu không cho tải về. Trang đã đọc được giữ mã hoá trên máy đã đăng ký của bạn đọc; hết quyền đọc là xoá. Trường cũng phải bật tính năng đọc offline.
              </p>
              </>
            )}
          </div>
        </div>
      )}
      <p className={`verdict${preview.open ? ' open' : ''}`} aria-live="polite"><strong>Kết quả:</strong> {preview.text}</p>
    </>
  );
}
