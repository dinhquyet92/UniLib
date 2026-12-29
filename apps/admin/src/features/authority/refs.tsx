'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Field, Options } from '../../components/field';
import { explain, sendTo } from '../../lib/send';
import styles from './authority.module.css';
import { AuthorityPicker } from './picker';
import { type Authority, BRIDGE, REF_LABELS } from './types';

/** Tham chiếu "xem thêm", rộng hơn, hẹp hơn. Đặt ở một bên là bên kia có theo. */
export function Refs({ authority: { id, kind, refs }, editable }: { authority: Authority; editable: boolean }) {
  const router = useRouter();
  const [relation, setRelation] = useState('see_also');
  const [error, setError] = useState<string | null>(null);
  const act = async (method: 'POST' | 'DELETE', path: string, body?: object) => {
    setError(null);
    const sent = await sendTo(BRIDGE, method, `${id}/refs${path}`, body);
    if (sent.ok) router.refresh();
    else setError(explain(sent.problem));
  };
  return (
    <section>
      <h2 className={styles.head}>Tham chiếu</h2>
      {refs.length === 0 && <p className="muted">Chưa nối với tên nào.</p>}
      <ul className={styles.refs}>
        {refs.map((ref) => (
          <li key={ref.id}>
            <span>{REF_LABELS[ref.kind]}: <a href={`/authority/${ref.id}`}>{ref.label}</a></span>
            {editable && <button type="button" aria-label={`Bỏ tham chiếu ${ref.label}`} onClick={() => void act('DELETE', `/${ref.id}`)}>Bỏ</button>}
          </li>
        ))}
      </ul>
      {editable && (
        <>
          {kind === 'subject' && (
            <Field id="quan-he" label="Quan hệ" hint="Tên bạn chọn bên dưới là gì của tên này.">
              {(aria) => <select {...aria} value={relation} onChange={(e) => setRelation(e.target.value)}><Options from={REF_LABELS} /></select>}
            </Field>
          )}
          <AuthorityPicker id="noi-toi" label="Thêm tham chiếu tới" kinds={kind === 'subject' ? ['subject'] : ['person', 'organization']} except={id}
            onPick={(hit) => void act('POST', '', { toId: hit.id, kind: relation })} />
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}

export function RemoveAuthority({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    if (!window.confirm(`Xoá “${label}”? Việc này không hoàn tác được.`)) return;
    const sent = await sendTo(BRIDGE, 'DELETE', id);
    if (sent.ok) router.push('/authority');
    else setError(explain(sent.problem));
  };
  return (
    <>
      <button type="button" onClick={() => void remove()}>Xoá</button>
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}
