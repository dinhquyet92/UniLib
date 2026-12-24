'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { explain, type Problem, sendTo } from '../lib/send';
import { day, type Grant, nameOf, type RolesView } from '../lib/tenant-admin';
import { Field } from './field';
import styles from './tenant-admin.module.css';

type Found = { name: string; code: string; status: string; linked: boolean };
const say = (problem: Problem) => (problem.status === 409 && problem.message ? problem.message : explain(problem));
const STATUS: Record<string, string> = { active: 'đang hoạt động', suspended: 'đang bị khoá', departed: 'đã rời trường', erased: 'đã xoá thông tin' };

export function StaffRoles({ view }: { view: RolesView }) {
  const router = useRouter();
  const [message, setMessage] = useState('');
  const label = (role: string) => view.roles.find((r) => r.role === role)?.label ?? role;
  const done = (text: string) => {
    setMessage(text);
    router.refresh();
  };
  return (
    <>
      <GrantForm view={view} onStart={() => setMessage('')} onDone={(grant) => done(`Đã cấp vai trò ${label(grant.role)} cho ${grant.person.name}. Có hiệu lực ở lần người đó mở trang kế tiếp.`)} />
      <p role="status" className="good">{message}</p>
      <section className="panel" aria-labelledby="dang-co">
        <h2 id="dang-co">Người đang có vai trò ({view.grants.length})</h2>
        <div className="scroll" tabIndex={0} role="region" aria-label="Danh sách vai trò đã cấp">
          <table>
            <thead>
              <tr>{['Người', 'Vai trò', 'Phạm vi', 'Hết hạn', 'Người cấp'].map((h) => <th key={h} scope="col">{h}</th>)}<td /></tr>
            </thead>
            <tbody>
              {view.grants.map((grant) => (
                <Row key={grant.id} grant={grant} label={label(grant.role)} onDone={(text) => done(text)} />
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function Row({ grant, label, onDone }: { grant: Grant; label: string; onDone: (text: string) => void }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const revoke = async () => {
    setBusy(true);
    const sent = await sendTo('quan-tri-truong', 'POST', `roles/${grant.id}/revoke`);
    setBusy(false);
    setAsking(false);
    if (sent.ok) onDone(`Đã thu hồi vai trò ${label} của ${grant.person.name}.`);
    else setError(say(sent.problem));
  };
  return (
    <tr>
      <th scope="row" className={styles.who}>
        {grant.person.name}{grant.mine && <> <span className="tag">Bạn</span></>}
        <small>{grant.person.code}{grant.person.status !== 'active' && `, ${STATUS[grant.person.status] ?? grant.person.status}`}</small>
      </th>
      <td>{label}</td>
      <td>{grant.library ? nameOf(grant.library.name) : 'Cả trường'}</td>
      <td>{grant.expiresAt ? (grant.expired ? <span className="bad">Đã hết hạn {day(grant.expiresAt)}</span> : `Hết ngày ${day(grant.expiresAt)}`) : 'Không hết hạn'}</td>
      <td>{grant.grantedBy ?? <span className="muted">Lúc cài đặt</span>}</td>
      <td>
        {asking ? (
          <span className="row-buttons">
            <button type="button" className={styles.danger} disabled={busy} onClick={revoke} aria-label={`Thu hồi ngay vai trò ${label} của ${grant.person.name}`}>Thu hồi ngay</button>
            <button type="button" onClick={() => setAsking(false)}>Không</button>
          </span>
        ) : (
          <button type="button" onClick={() => { setError(''); setAsking(true); }} aria-label={`Thu hồi vai trò ${label} của ${grant.person.name}`}>Thu hồi</button>
        )}
        {error && <small role="alert" className="bad">{error}</small>}
      </td>
    </tr>
  );
}

function GrantForm({ view, onStart, onDone }: { view: RolesView; onStart: () => void; onDone: (grant: Grant) => void }) {
  const [code, setCode] = useState('');
  const [found, setFound] = useState<Found | null | undefined>(undefined);
  const [role, setRole] = useState('');
  const [libraryId, setLibraryId] = useState('');
  const [expiresOn, setExpiresOn] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const info = view.roles.find((r) => r.role === role);
  const look = async () => {
    setFound(undefined);
    setProblem('');
    if (!code.trim()) return setErrors({ code: 'Hãy nhập mã cán bộ hoặc sinh viên' });
    const sent = await sendTo<{ person: Found | null }>('quan-tri-truong', 'GET', `people?code=${encodeURIComponent(code.trim())}`);
    if (sent.ok) {
      setFound(sent.data.person);
      setErrors({ ...errors, code: sent.data.person ? '' : `Không có hồ sơ nào mang mã ${code.trim()}` });
    } else setErrors({ code: sent.problem.fields?.code ?? explain(sent.problem) });
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setProblem('');
    onStart();
    const sent = await sendTo<Grant>('quan-tri-truong', 'POST', 'roles', {
      code: code.trim(), role, libraryId: info?.perLibrary ? libraryId || null : null, expiresOn: expiresOn || null,
    });
    setBusy(false);
    if (sent.ok) {
      setErrors({});
      setCode('');
      setFound(undefined);
      setExpiresOn('');
      onDone(sent.data);
    } else if (sent.problem.fields) setErrors(sent.problem.fields);
    else setProblem(say(sent.problem));
  };
  return (
    <form className="panel tinted" onSubmit={submit} aria-labelledby="cap-vai-tro" noValidate>
      <h2 id="cap-vai-tro">Cấp vai trò</h2>
      <div className="grid">
        <Field id="ma" label="Mã cán bộ hoặc sinh viên" error={errors.code}
          hint={found ? `${found.name}, ${STATUS[found.status] ?? found.status}${found.linked ? '' : ', chưa đăng nhập lần nào'}` : 'Nhập đúng mã rồi bấm Tra để xem tên trước khi cấp'}>
          {(aria) => (
            <span className="search">
              <input {...aria} value={code} maxLength={100} autoComplete="off" onChange={(event) => { setCode(event.target.value); setFound(undefined); }} />
              <button type="button" onClick={look}>Tra</button>
            </span>
          )}
        </Field>
        <Field id="vai-tro" label="Vai trò" error={errors.role} hint={info?.about}>
          {(aria) => (
            <select {...aria} value={role} onChange={(event) => setRole(event.target.value)}>
              <option value="">Chọn vai trò</option>
              {view.roles.map((r) => <option key={r.role} value={r.role}>{r.label}</option>)}
            </select>
          )}
        </Field>
        <Field id="co-so" label="Phạm vi" error={errors.libraryId} hint={info && !info.perLibrary ? 'Vai trò này luôn áp dụng cho cả trường' : undefined}>
          {(aria) => (
            <select {...aria} value={info?.perLibrary ? libraryId : ''} disabled={!info?.perLibrary} onChange={(event) => setLibraryId(event.target.value)}>
              <option value="">Cả trường</option>
              {view.libraries.map((l) => <option key={l.id} value={l.id}>{nameOf(l.name)}</option>)}
            </select>
          )}
        </Field>
        <Field id="het-han" label="Hết hạn (không bắt buộc)" error={errors.expiresOn} hint="Hết ngày này thì mất quyền. Nên đặt cho người hỗ trợ kỹ thuật hay cộng tác tạm thời">
          {(aria) => <input {...aria} type="date" value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} />}
        </Field>
      </div>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <button type="submit" className="main" disabled={busy}>Cấp vai trò</button>
    </form>
  );
}
