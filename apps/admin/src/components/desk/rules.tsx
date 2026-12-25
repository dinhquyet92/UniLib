'use client';
import { type FormEvent, useState } from 'react';
import { AFFILIATIONS, date, deskSend, LOAN_TYPES, nameOf } from '../../lib/desk-client';
import { explain, type Problem } from '../../lib/send';
import type { Library } from './checkout';

export interface Rule {
  libraryId: string | null; affiliation: string | null; loanType: string | null; priority: number; maxLoans: number; loanDays: number;
  maxRenewals: number; finePerDay: number; fineCap: number | null; maxHolds: number; holdPickupDays: number; maxDebt: number; lostFee: number;
  remindDays: number;
}
const NUMBERS: [keyof Rule, string][] = [
  ['priority', 'Ưu tiên'], ['maxLoans', 'Số cuốn'], ['loanDays', 'Số ngày'], ['maxRenewals', 'Lần gia hạn'], ['finePerDay', 'Phạt/ngày (đ)'],
  ['fineCap', 'Trần phạt (đ)'], ['remindDays', 'Nhắc trước (ngày)'], ['maxHolds', 'Đặt trước'], ['holdPickupDays', 'Ngày giữ sách'], ['maxDebt', 'Nợ tối đa (đ)'], ['lostFee', 'Phí mất gợi ý (đ)'],
];
const EMPTY: Rule = { libraryId: null, affiliation: null, loanType: null, priority: 10, maxLoans: 5, loanDays: 14, maxRenewals: 2, finePerDay: 2000, fineCap: 100_000, maxHolds: 5, holdPickupDays: 3, maxDebt: 0, lostFee: 0, remindDays: 2 };

export function Rules({ rules: initial, libraries, manager }: { rules: Rule[]; libraries: Library[]; manager: boolean }) {
  const [rules, setRules] = useState(initial.map(({ ...rule }) => { delete (rule as { id?: string }).id; return rule; }));
  const [problem, setProblem] = useState<Problem | null>(null);
  const [saved, setSaved] = useState('');
  const set = (i: number, change: Partial<Rule>) => { setRules(rules.map((rule, n) => (n === i ? { ...rule, ...change } : rule))); setSaved(''); };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    const reply = await deskSend<Rule[]>('PUT', 'rules', { rules });
    if (!reply.ok) return setProblem(reply.problem);
    setProblem(null);
    setSaved('Đã lưu luật mượn. Lượt đang mở vẫn giữ luật lúc mượn.');
  };
  const error = (i: number, key: string) => problem?.fields?.[`rules.${i}.${key}`];
  const choice = (i: number, key: 'libraryId' | 'affiliation' | 'loanType', from: [string, string][], all: string) => (
    <select aria-label={`${all} dòng ${i + 1}`} disabled={!manager} value={rules[i]![key] ?? ''} aria-invalid={error(i, key) ? true : undefined}
      onChange={(e) => set(i, { [key]: e.target.value || null })}>
      <option value="">{all}</option>
      {from.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select>
  );
  return (
    <form onSubmit={save}>
      <p className="hint">Mỗi dòng áp cho một cơ sở, nhóm bạn đọc và cách mượn; ô “Mọi …” là áp cho tất cả. Dòng có số ưu tiên lớn hơn thắng. Các con số ban đầu là đề xuất, hãy sửa theo quy chế của trường.</p>
      <div className="scroll" tabIndex={0} role="region" aria-label="Bảng luật mượn">
        <table className="rules">
          <thead><tr><th scope="col">Cơ sở</th><th scope="col">Nhóm</th><th scope="col">Cách mượn</th>{NUMBERS.map(([key, label]) => <th key={key} scope="col">{label}</th>)}<td /></tr></thead>
          <tbody>
            {rules.map((rule, i) => (
              <tr key={i}>
                <td>{choice(i, 'libraryId', libraries.map(({ id, name }) => [id, nameOf(name)]), 'Mọi cơ sở')}</td>
                <td>{choice(i, 'affiliation', Object.entries(AFFILIATIONS), 'Mọi nhóm')}</td>
                <td>{choice(i, 'loanType', Object.entries(LOAN_TYPES), 'Mọi cách')}</td>
                {NUMBERS.map(([key, label]) => (
                  <td key={key}>
                    <input aria-label={`${label} dòng ${i + 1}`} inputMode="numeric" disabled={!manager} title={error(i, key)}
                      aria-invalid={error(i, key) ? true : undefined} value={rule[key] ?? ''}
                      onChange={(e) => set(i, { [key]: e.target.value === '' ? (key === 'fineCap' ? null : 0) : Number(e.target.value.replace(/\D/g, '')) })} />
                  </td>
                ))}
                <td>{manager && <button type="button" aria-label={`Xoá dòng ${i + 1}`} onClick={() => setRules(rules.filter((_, n) => n !== i))}>Xoá</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {problem && <p className="error" role="alert">{explain(problem)}</p>}
      <p role="status" className="good">{saved}</p>
      {manager ? (
        <div className="row-buttons"><button type="button" onClick={() => setRules([...rules, EMPTY])}>Thêm dòng</button><button type="submit" className="main">Lưu luật mượn</button></div>
      ) : <p className="muted">Chỉ quản lý mượn trả sửa được luật.</p>}
    </form>
  );
}

/** Công cụ "thử": người này mượn cuốn này hôm nay thì ra sao. */
export function TryRule() {
  const [query, setQuery] = useState('');
  const [barcode, setBarcode] = useState('');
  const [answer, setAnswer] = useState('');
  const run = async (event: FormEvent) => {
    event.preventDefault();
    const people = await deskSend<{ id: string; fullName: string; code: string | null }[]>('GET', `patrons?q=${encodeURIComponent(query.trim())}`);
    if (!people.ok) return setAnswer(explain(people.problem));
    const person = people.data.find(({ code }) => code === query.trim()) ?? (people.data.length === 1 ? people.data[0] : undefined);
    if (!person) return setAnswer(people.data.length ? 'Có nhiều bạn đọc khớp, hãy nhập đúng mã thẻ.' : 'Không tìm thấy bạn đọc này.');
    const reply = await deskSend<{ ok: boolean; message: string | null; dueAt: string | null; rule: Rule | null }>('GET', `rules/try?personId=${person.id}&barcode=${encodeURIComponent(barcode.trim())}`);
    if (!reply.ok) return setAnswer(explain(reply.problem));
    const { ok, message, dueAt, rule } = reply.data;
    setAnswer(ok ? `${person.fullName} mượn được, hạn trả ${date(dueAt)} (tối đa ${rule?.maxLoans} cuốn, gia hạn ${rule?.maxRenewals} lần).` : `${person.fullName} chưa mượn được: ${message}`);
  };
  return (
    <form className="panel" onSubmit={run} aria-labelledby="thu-luat">
      <h2 id="thu-luat">Thử luật</h2>
      <div className="grid">
        <div className="field"><label htmlFor="thu-ban-doc">Mã thẻ bạn đọc</label><input id="thu-ban-doc" required value={query} onChange={(e) => setQuery(e.target.value)} /></div>
        <div className="field"><label htmlFor="thu-sach">Mã vạch sách</label><input id="thu-sach" required value={barcode} onChange={(e) => setBarcode(e.target.value)} /></div>
      </div>
      <button type="submit">Thử</button>
      <p role="status" className="verdict-line">{answer}</p>
    </form>
  );
}
