'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Field } from '../../components/field';
import { explain, sendTo } from '../../lib/send';
import styles from './sis.module.css';
import type { LineStatus, PeoplePreview } from './types';

const COLUMNS: readonly [string, string, boolean][] = [
  ['ma_so', 'Mã sinh viên hoặc cán bộ, trùng mã đăng nhập của trường', true], ['ho_ten', 'Họ tên', true],
  ['loai', 'dai_hoc, sau_dai_hoc, giang_vien, can_bo hoặc cuu_sinh_vien', true], ['khoa', 'Mã khoa, viện', false],
  ['email', 'Email; để trống thì giữ email đang có', false], ['trang_thai', 'hoat_dong, tam_dung hoặc da_nghi; để trống là đang hoạt động', false],
  ['tu_ngay', 'Ngày bắt đầu', false], ['den_ngay', 'Ngày kết thúc, nếu biết', false],
];
const SAMPLE = ['20260001,Nguyễn Văn An,dai_hoc,CNTT,an.nv@sv.truong.example,hoat_dong,2026-09-07,', 'CB0012,Trần Thị Bình,giang_vien,CNTT,,,,'];
const STATUS: Record<LineStatus, [string, string]> = {
  new: ['Thêm mới', 'new'], update: ['Cập nhật', 'staff'], same: ['Không đổi', ''], skip: ['Bỏ qua', ''], error: ['Lỗi', 'error'],
};
const number = (value: number | undefined) => (value ?? 0).toLocaleString('vi');

/** Nhập tệp người học, cán bộ: xem trước, rồi nhập đúng tệp đã xem. */
export function PeopleImport() {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [complete, setComplete] = useState(false);
  const [plan, setPlan] = useState<PeoplePreview | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');
  const [busy, setBusy] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (plan) heading.current?.focus(); }, [plan]);

  async function open(next: File | null, full: boolean) {
    setFile(next);
    setComplete(full);
    setPlan(null);
    setConfirm(false);
    setError('');
    setDone('');
    if (!next) return;
    if (next.size > 10 * 1024 * 1024) return setError('Tệp quá lớn. Mỗi tệp tối đa 10 MB.');
    setBusy('Đang đọc và đối chiếu…');
    const sent = await sendTo<PeoplePreview>('dao-tao', 'POST', `people/preview${full ? '?complete=1' : ''}`, next);
    setBusy('');
    if (!sent.ok) return setError(explain(sent.problem));
    setPlan(sent.data);
  }
  async function run() {
    if (!file || !plan || busy) return;
    setBusy('Đang nhập…');
    setError('');
    const query = new URLSearchParams({ digest: plan.digest, name: file.name.slice(0, 200), ...(complete && { complete: '1' }), ...(confirm && { confirm: '1' }) });
    const sent = await sendTo<{ summary: Record<string, number> }>('dao-tao', 'POST', `people?${query}`, file);
    setBusy('');
    if (!sent.ok) return setError(sent.problem.status === 0 ? 'Mất kết nối giữa chừng. Hãy tải lại trang và xem danh sách bên dưới để biết đã nhập chưa.' : explain(sent.problem));
    const { summary } = sent.data;
    setPlan(null);
    setFile(null);
    if (input.current) input.current.value = '';
    setDone(`Đã nhập: ${number(summary.new)} dòng mới, ${number(summary.update)} dòng cập nhật, ${number(summary.stopped)} người ngừng hoạt động${summary.error ? `, bỏ qua ${number(summary.error)} dòng lỗi` : ''}.`);
    router.refresh();
  }
  function sample() {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([`\ufeff${COLUMNS.map(([name]) => name).join(',')}\r\n${SAMPLE.join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' }));
    link.download = 'mau-nguoi-hoc.csv';
    link.click();
    URL.revokeObjectURL(link.href);
  }

  const total = plan ? plan.lines.length + plan.hidden : 0;
  const changes = plan ? (plan.summary.new ?? 0) + (plan.summary.update ?? 0) + (plan.summary.absent ?? 0) : 0;
  return (
    <>
      <section className="panel" aria-labelledby="nhap-nguoi">
        <h2 id="nhap-nguoi">Nhập người học, cán bộ</h2>
        <details>
          <summary>Các cột của tệp</summary>
          <div className="scroll">
            <table className={styles.columns}>
              <thead><tr><th>Cột</th><th>Nội dung</th><th>Bắt buộc</th></tr></thead>
              <tbody>{COLUMNS.map(([name, label, required]) => <tr key={name}><td>{name}</td><td>{label}</td><td>{required ? 'Có' : ''}</td></tr>)}</tbody>
            </table>
          </div>
          <p className="hint">Một người có hai tư cách thì ghi hai dòng. Ngày viết 2026-09-07 hoặc 07/09/2026.</p>
        </details>
        <p><button type="button" onClick={sample}>Tải tệp mẫu</button></p>
        <label className={styles.check}>
          <input type="checkbox" checked={complete} disabled={busy !== ''} onChange={(event) => void open(file, event.target.checked)} />
          Đây là danh sách đầy đủ: người không có trong tệp sẽ ngừng hoạt động
        </label>
        <Field id="tep-nguoi" label="Chọn tệp CSV" error={error || undefined}
          hint="CSV bảng mã UTF-8 (trong Excel: Lưu thành “CSV UTF-8”), tối đa 10 MB và 60.000 dòng. Chưa ghi gì cho tới khi bạn xem trước và bấm nhập.">
          {(aria) => <input {...aria} ref={input} type="file" accept=".csv,text/csv" disabled={busy !== ''} onChange={(event) => void open(event.target.files?.[0] ?? null, complete)} />}
        </Field>
        <p role="status" className={done ? 'good' : 'muted'}>{busy || done}</p>
      </section>
      {plan && (
        <section className="panel" aria-labelledby="xem-truoc">
          <h2 id="xem-truoc" tabIndex={-1} ref={heading}>Xem trước {number(total)} dòng</h2>
          <ul className={styles.stats}>
            {(Object.keys(STATUS) as LineStatus[]).filter((status) => plan.summary[status]).map((status) => (
              <li key={status}><strong>{number(plan.summary[status])}</strong>{STATUS[status][0]}</li>
            ))}
            <li><strong>{number(plan.summary.stopped)}</strong>Người ngừng hoạt động</li>
          </ul>
          {plan.ignoredColumns.length > 0 && <p className="muted">Bỏ qua các cột không dùng: {plan.ignoredColumns.join(', ')}.</p>}
          {plan.needsConfirm && (
            <div className="alert" role="alert">
              <h2>Lần nhập này cho nhiều người ngừng hoạt động</h2>
              <p>{number(plan.summary.stopped)} trên {number(plan.summary.active)} người đang hoạt động sẽ không mượn sách được nữa. Thường là do tệp xuất thiếu dòng. Hãy so với Quản lý đào tạo trước khi nhập.</p>
              <label className={styles.check}><input type="checkbox" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} /> Tôi đã kiểm tra, danh sách này đúng</label>
            </div>
          )}
          {plan.stopped.length > 0 && (
            <details>
              <summary>Người sẽ ngừng hoạt động</summary>
              <ul>{plan.stopped.map((person) => <li key={person}>{person}</li>)}</ul>
              {(plan.summary.stopped ?? 0) > plan.stopped.length && <p className="muted">và {number(plan.summary.stopped! - plan.stopped.length)} người khác</p>}
            </details>
          )}
          <div className="actions">
            <button type="button" className="main" disabled={busy !== '' || changes === 0 || (plan.needsConfirm && !confirm)} onClick={() => void run()}>Nhập tệp này</button>
            <p className="muted">Dòng lỗi được bỏ qua; các dòng khác vẫn vào. Không xoá hồ sơ nào.</p>
          </div>
          {plan.lines.length === 0 ? <p className="muted">Mọi dòng đều không đổi so với hiện tại.</p> : (
            <ul className="records preview">
              {plan.lines.map(({ line, status, label, errors, warnings }) => (
                <li key={line}>
                  <div>
                    <strong>Dòng {line}. {label}</strong>
                    {errors.map((text) => <p key={text} className="error">{text}</p>)}
                    {warnings.map((text) => <p key={text}>{text}</p>)}
                  </div>
                  <div className="record-side"><span className={`tag ${STATUS[status][1]}`}>{STATUS[status][0]}</span></div>
                </li>
              ))}
            </ul>
          )}
          {plan.hidden > 0 && plan.lines.length > 0 && <p className="muted">Không hiện {number(plan.hidden)} dòng còn lại; dòng lỗi được xếp lên đầu.</p>}
        </section>
      )}
    </>
  );
}
