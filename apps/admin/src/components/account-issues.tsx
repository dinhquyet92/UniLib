'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { type Issue, type PersonCard, RESOLUTION, STATUS } from '../lib/account-issues';
import { when } from '../lib/cataloging';
import { explain, type Problem, sendTo } from '../lib/send';
import styles from './account-issues.module.css';

const say = (problem: Problem) => (problem.status === 409 && problem.message ? problem.message : explain(problem));

export function AccountIssues({ issues, resolved }: { issues: Issue[]; resolved: boolean }) {
  const router = useRouter();
  const [message, setMessage] = useState('');
  const done = (text: string) => {
    setMessage(text);
    router.refresh();
  };
  return (
    <>
      <p role="status" className="good">{message}</p>
      {issues.length === 0 ? (
        <p className="empty">{resolved ? 'Chưa có trường hợp nào được xử lý trong 90 ngày qua.' : 'Không có tài khoản nào đang chờ. Mọi người đăng nhập đều đã nối được với hồ sơ.'}</p>
      ) : (
        <ul className={`records ${styles.list}`}>
          {issues.map((issue) => (
            <li key={issue.id} aria-labelledby={`tk-${issue.id}`}>
              <div>
                <h2 id={`tk-${issue.id}`}>{issue.name ?? 'Tài khoản không ghi tên'}</h2>
                <p>
                  Mã trong tài khoản đăng nhập: <strong>{issue.code}</strong>
                  {issue.email && <> · {issue.email}</>}
                </p>
                <p>
                  {issue.attempts > 1 ? `Đăng nhập ${issue.attempts} lần, lần đầu ${when(issue.firstSeen)}, lần cuối ${when(issue.lastSeen)}` : `Đăng nhập lúc ${when(issue.lastSeen)}`}
                </p>
                {resolved ? <Outcome issue={issue} /> : <Open issue={issue} onDone={done} />}
              </div>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Outcome({ issue }: { issue: Issue }) {
  return (
    <p>
      <span className={issue.resolution === 'dismissed' ? 'tag' : 'tag new'}>{RESOLUTION[issue.resolution!]}</span>{' '}
      {issue.person && <>{issue.person.name}{issue.person.code && ` (${issue.person.code})`}. </>}
      {issue.resolvedBy ? `${issue.resolvedBy}, ${when(issue.resolvedAt!)}` : when(issue.resolvedAt!)}
      {issue.note && <><br />Ghi chú: {issue.note}</>}
    </p>
  );
}

function Open({ issue, onDone }: { issue: Issue; onDone: (text: string) => void }) {
  const who = issue.name ?? issue.code;
  return (
    <>
      {issue.kind === 'not_found' ? (
        <p className="notice">
          Không có hồ sơ nào mang mã này. Thường do phòng đào tạo chưa gửi dữ liệu của người này (lần đăng nhập sau sẽ tự nối),
          hoặc mã trong tài khoản đăng nhập bị gõ sai.
        </p>
      ) : (
        <p className="notice">
          Mã này đã thuộc hồ sơ {issue.owner ? <strong>{issue.owner.name}</strong> : 'khác'}, đang nối với một tài khoản đăng nhập khác.
          Thường do người này được cấp tài khoản mới; cũng có thể là người khác mượn mã.
        </p>
      )}
      {issue.kind === 'not_found' ? <LinkForm issue={issue} onDone={onDone} /> : <Relink issue={issue} onDone={onDone} />}
      <Dismiss issue={issue} onDone={() => onDone(`Đã đóng trường hợp của ${who}.`)} />
    </>
  );
}

function LinkForm({ issue, onDone }: { issue: Issue; onDone: (text: string) => void }) {
  const [code, setCode] = useState('');
  const [found, setFound] = useState<PersonCard | null | undefined>(undefined);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const id = `ma-${issue.id}`;
  const look = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    const sent = await sendTo<{ person: PersonCard | null }>('tai-khoan', 'GET', `people?code=${encodeURIComponent(code.trim())}`);
    setBusy(false);
    if (sent.ok) setFound(sent.data.person);
    else setError(say(sent.problem));
  };
  const link = async () => {
    setBusy(true);
    const sent = await sendTo('tai-khoan', 'POST', `${issue.id}/link`, { code: found!.code });
    setBusy(false);
    if (sent.ok) onDone(`Đã nối tài khoản với hồ sơ ${found!.name}. Người này đăng nhập lại là có đủ quyền.`);
    else setError(say(sent.problem));
  };
  const blocked = found && (found.staff ? 'Hồ sơ có vai trò nghiệp vụ, phải nhờ quản trị trường xử lý.'
    : found.status !== 'active' ? `Hồ sơ ${STATUS[found.status] ?? found.status}.`
    : found.linked ? 'Hồ sơ đã nối với một tài khoản đăng nhập khác.' : '');
  return (
    <details>
      <summary>Nối với hồ sơ đúng</summary>
      <form onSubmit={look} className="series">
        <label htmlFor={id}>Mã sinh viên hoặc cán bộ của hồ sơ đúng
          <input id={id} value={code} onChange={(event) => { setCode(event.target.value); setFound(undefined); }} maxLength={100} required autoComplete="off" />
        </label>
        <button type="submit" disabled={busy}>Tra</button>
      </form>
      {found === null && <p className="bad">Không có hồ sơ nào mang mã {code.trim()}. Màn hình này không tạo hồ sơ mới; hãy nhờ phòng đào tạo kiểm tra.</p>}
      {found && (
        <div className="panel tinted">
          <p><strong>{found.name}</strong> ({found.code}), {STATUS[found.status] ?? found.status}</p>
          {blocked ? <p className="bad">{blocked}</p> : (
            <button type="button" className="main" disabled={busy} onClick={link}>Nối với hồ sơ này</button>
          )}
        </div>
      )}
      {error && <p className="bad" role="alert">{error}</p>}
    </details>
  );
}

function Relink({ issue, onDone }: { issue: Issue; onDone: (text: string) => void }) {
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const owner = issue.owner;
  if (!owner) return null;
  if (owner.staff) return <p className="bad">Hồ sơ này có vai trò nghiệp vụ nên không chuyển được ở đây. Hãy nhờ quản trị trường thu hồi vai trò trước.</p>;
  if (owner.status !== 'active') return <p className="bad">Hồ sơ {STATUS[owner.status] ?? owner.status}, không chuyển được.</p>;
  const move = async () => {
    setBusy(true);
    const sent = await sendTo('tai-khoan', 'POST', `${issue.id}/relink`, { confirmed: true });
    setBusy(false);
    if (sent.ok) onDone(`Đã chuyển hồ sơ ${owner.name} sang tài khoản mới. Tài khoản cũ từ giờ chỉ vào được với quyền khách.`);
    else setError(say(sent.problem));
  };
  return (
    <details>
      <summary>Chuyển hồ sơ sang tài khoản mới</summary>
      <p>Tài khoản đăng nhập cũ sẽ mất quyền ngay ở lần dùng kế tiếp; lượt mượn, ghi chú và lịch sử vẫn ở nguyên trong hồ sơ.</p>
      <label className={styles.check}>
        <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
        <span>Tôi đã đối chiếu thẻ sinh viên hoặc giấy tờ: người đang đăng nhập đúng là {owner.name}</span>
      </label>
      <p><button type="button" className="main" disabled={!checked || busy} onClick={move}>Chuyển sang tài khoản mới</button></p>
      {error && <p className="bad" role="alert">{error}</p>}
    </details>
  );
}

function Dismiss({ issue, onDone }: { issue: Issue; onDone: () => void }) {
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const id = `dong-${issue.id}`;
  const close = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const sent = await sendTo('tai-khoan', 'POST', `${issue.id}/dismiss`, { note });
    setBusy(false);
    if (sent.ok) onDone();
    else setError(say(sent.problem));
  };
  return (
    <details>
      <summary>Đóng, không nối</summary>
      <form onSubmit={close}>
        <div className="field">
          <label htmlFor={id}>Vì sao đóng</label>
          <textarea id={id} rows={2} maxLength={500} required value={note} onChange={(event) => setNote(event.target.value)} />
        </div>
        <button type="submit" disabled={busy}>Đóng</button>
      </form>
      {error && <p className="bad" role="alert">{error}</p>}
    </details>
  );
}
