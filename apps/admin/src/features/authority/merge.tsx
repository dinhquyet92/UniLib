'use client';
import { Notice, Stepper, Tag, Tile, Tiles } from '@unilib/ui';
import { useRouter } from 'next/navigation';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Field, Options } from '../../components/field';
import { VISIBILITY } from '../../lib/cataloging';
import { explain, type Problem, sendTo } from '../../lib/send';
import styles from './authority.module.css';
import { AuthorityPicker } from './picker';
import { BRIDGE, count, type Hit, type Kind, KIND_LABELS, type Preview } from './types';

const STEPS = ['Chọn hai tên', 'Xem trước', 'Gộp'];
export const MergeSteps = ({ at }: { at: number }) => (
  <Stepper label="Các bước gộp" steps={STEPS.map((label, i) => ({ label, state: i < at ? 'done' : i === at ? 'now' : 'todo' }))} />
);
const pairPath = (from: string, into: string) => `/authority/gop?tu=${from}&vao=${into}`;

/** Chọn tay hai tên. from: đã chọn sẵn tên sẽ mất, từ trang chi tiết. */
export function PickPair({ kind: initial, from: start }: { kind: Kind; from: { id: string; label: string } | null }) {
  const router = useRouter();
  const [kind, setKind] = useState(initial);
  const [from, setFrom] = useState<Pick<Hit, 'id' | 'label'> | null>(start);
  const [into, setInto] = useState<Pick<Hit, 'id' | 'label'> | null>(null);
  const chosen = (name: string, hit: { label: string }, clear: () => void) => (
    <p className={styles.linked}><span>{name}: <strong>{hit.label}</strong></span><button type="button" aria-label={`Chọn lại ${name.toLowerCase()}`} onClick={clear}>Chọn lại</button></p>
  );
  return (
    <div className="ul-form">
      {!start && (
        <Field id="loai-gop" label="Loại">
          {(aria) => <select {...aria} value={kind} onChange={(e) => { setKind(e.target.value as Kind); setFrom(null); setInto(null); }}><Options from={KIND_LABELS} /></select>}
        </Field>
      )}
      {from ? chosen('Tên sẽ mất', from, () => setFrom(null)) : <AuthorityPicker key={`tu-${kind}`} id="tu" label="Tên sẽ mất" hint="Tài liệu của tên này chuyển sang tên giữ lại." kinds={[kind]} except={into?.id} onPick={setFrom} />}
      {into ? chosen('Tên giữ lại', into, () => setInto(null)) : <AuthorityPicker key={`vao-${kind}`} id="vao" label="Tên giữ lại" kinds={[kind]} except={from?.id} onPick={setInto} />}
      <button type="button" className="main" disabled={!from || !into} onClick={() => { if (from && into) router.push(pairPath(from.id, into.id)); }}>Xem trước</button>
    </div>
  );
}

/** Xem trước rồi gộp. Bắt gõ lại số tài liệu bị đổi: đây là thao tác hàng loạt, bấm nhầm rất phiền. */
export function MergeFlow({ fromId, intoId }: { fromId: string; intoId: string }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [typed, setTyped] = useState('');
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const load = useCallback(async () => {
    setPreview(null);
    setProblem(null);
    setTyped('');
    setWrong(false);
    const sent = await sendTo<Preview>(BRIDGE, 'POST', 'merge/preview', { fromId, intoId });
    if (sent.ok) setPreview(sent.data);
    else setProblem(sent.problem);
  }, [fromId, intoId]);
  useEffect(() => { void load(); }, [load]);

  async function apply(event: FormEvent) {
    event.preventDefault();
    if (!preview || busy) return;
    if (typed.replace(/[.\s]/g, '') !== String(preview.counts.instances)) return setWrong(true);
    setWrong(false);
    setBusy(true);
    setProblem(null);
    const sent = await sendTo(BRIDGE, 'POST', 'merge', { fromId, intoId, previewToken: preview.previewToken });
    setBusy(false);
    if (sent.ok) setDone(true);
    else setProblem(sent.problem);
  }

  if (done && preview) {
    return (
      <>
        <MergeSteps at={3} />
        <Notice tone="ok">Đã gộp “{preview.from.label}” vào “{preview.into.label}”. Trang tìm kiếm cập nhật sau ít phút.</Notice>
        <p className="row-buttons">
          <a className="button" href={`/authority/${intoId}`}>Xem “{preview.into.label}”</a>
          <a className="button" href="/authority/gop?xem=da-gop">Các lần gộp, hoàn tác</a>
          <a className="button" href={`/authority/gop?loai=${preview.into.kind}`}>Gộp tiếp</a>
        </p>
      </>
    );
  }
  const stale = problem?.code === 'stale_preview';
  return (
    <>
      <MergeSteps at={1} />
      {problem && (
        <Notice tone="bad">
          <p>{explain(problem)}</p>
          {stale ? <button type="button" onClick={() => void load()}>Xem trước lại</button> : <a href="/authority/gop">Chọn hai tên khác</a>}
        </Notice>
      )}
      {!preview && !problem && <p role="status">Đang tính những gì sẽ đổi…</p>}
      {preview && !stale && (
        <>
          <div className={styles.pair}>
            <div><h3>Tên sẽ mất</h3><p>{preview.from.label}</p>{preview.from.uri && <p className="muted">{preview.from.uri}</p>}</div>
            <div><h3>Tên giữ lại</h3><p>{preview.into.label}</p>{preview.into.uri && <p className="muted">{preview.into.uri}</p>}</div>
          </div>
          <p><a href={pairPath(intoId, fromId)}>Đổi chiều: giữ “{preview.from.label}”</a></p>
          <Tiles>
            <Tile value={count(preview.counts.instances)} label="tài liệu bị đổi" />
            <Tile value={count(preview.counts.publicInstances)} label="đang công khai" />
            <Tile value={count(preview.counts.contributions + preview.counts.subjects)} label="liên kết chuyển sang" />
          </Tiles>
          <section>
            <h2 className={styles.head}>Bạn đọc và hệ thống ngoài sẽ thấy</h2>
            <ul className={styles.plain}>{preview.effects.map((line) => <li key={line}>{line}</li>)}</ul>
            {preview.gains.variants.length > 0 && <p>Thêm vào tên khác của “{preview.into.label}”: {preview.gains.variants.join('; ')}</p>}
          </section>
          {preview.samples.length > 0 && (
            <section>
              <h2 className={styles.head}>{preview.samples.length < preview.counts.instances ? `${preview.samples.length} trong ${count(preview.counts.instances)} tài liệu` : 'Tài liệu bị đổi'}</h2>
              <ul className={styles.plain}>{preview.samples.map(({ id, title, visibility }) => <li key={id}>{title}{visibility !== 'public' && ` (${VISIBILITY[visibility].toLowerCase()})`}</li>)}</ul>
            </section>
          )}
          <form className="ul-form" noValidate onSubmit={(event) => void apply(event)}>
            <Field id="xac-nhan" label={`Gõ lại số tài liệu bị đổi (${count(preview.counts.instances)}) để gộp`} hint={`Hoàn tác được trong ${preview.undoDays} ngày. Chỗ nào có người sửa tay sau khi gộp thì không trả lại được.`} error={wrong ? 'Số chưa khớp, hãy đọc lại phần xem trước' : undefined}>
              {(aria) => <input {...aria} value={typed} inputMode="numeric" autoComplete="off" maxLength={9} onChange={(e) => setTyped(e.target.value)} />}
            </Field>
            <div className="ul-actions">
              <button type="submit" className="main" disabled={busy}>{busy ? 'Đang gộp…' : 'Gộp'}</button>
              <a className="button" href="/authority/gop">Huỷ</a>
            </div>
          </form>
        </>
      )}
    </>
  );
}

/** undone: đã hoàn tác. Giữ nguyên thành phần này khi trang nạp lại, để câu báo phần không trả lại được không biến mất. */
export function UndoMerge({ id, from, into, undone }: { id: string; from: string; into: string; undone: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [skipped, setSkipped] = useState<number | null>(null);
  const undo = async () => {
    if (!window.confirm(`Tách “${from}” ra khỏi “${into}” và trả lại các tài liệu của nó?`)) return;
    setBusy(true);
    setProblem(null);
    const sent = await sendTo<{ skipped: number }>(BRIDGE, 'POST', `merges/${id}/undo`);
    setBusy(false);
    if (!sent.ok) return setProblem(sent.problem);
    setSkipped(sent.data.skipped);
    router.refresh();
  };
  return (
    <div>
      {undone && <Tag>Đã hoàn tác</Tag>}
      {!undone && skipped === null && <button type="button" disabled={busy} aria-label={`Hoàn tác gộp ${from} vào ${into}`} onClick={() => void undo()}>{busy ? 'Đang hoàn tác…' : 'Hoàn tác'}</button>}
      {skipped !== null && <p role="status">{skipped > 0 ? `${count(skipped)} liên kết đã bị sửa hoặc xoá từ sau lúc gộp nên giữ nguyên.` : 'Mọi tài liệu đã trở về tên cũ.'}</p>}
      {problem && <p className="error" role="alert">{explain(problem)}</p>}
    </div>
  );
}
