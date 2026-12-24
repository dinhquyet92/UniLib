'use client';
import { useState } from 'react';
import { type Collection, flatten, type Placement } from '../lib/cataloging';
import { explain, type Problem, send } from '../lib/send';
import { Field } from './field';

/** Khoa và bộ sưu tập của một biểu ghi (docs/13, mục 13.2 và 13.6). Lưu riêng, không đổi số phiên bản của biểu mẫu. */
export function PlacementFields({ recordId, initial, units, collections, editable }: {
  recordId: string; initial: Placement; units: { code: string; name: { vi: string } }[]; collections: Collection[]; editable: boolean;
}) {
  const [saved, setSaved] = useState(initial);
  const [orgUnit, setOrgUnit] = useState(initial.orgUnit ?? '');
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set(initial.collections));
  const [problem, setProblem] = useState<Problem | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = flatten(collections);
  const dirty = orgUnit !== (saved.orgUnit ?? '') || [...chosen].sort().join() !== [...saved.collections].sort().join();

  async function save() {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    const sent = await send<Placement>('PUT', `records/${recordId}/placement`, { orgUnit: orgUnit || null, collections: [...chosen] });
    setBusy(false);
    if (!sent.ok) return setProblem(sent.problem);
    setSaved(sent.data);
    setMessage('Đã lưu khoa và bộ sưu tập.');
  }
  const current = units.find(({ code }) => code === orgUnit);
  return (
    <section className="panel" aria-labelledby="xep-cho">
      <h2 id="xep-cho">Khoa và bộ sưu tập</h2>
      {!editable && <p className="muted">Chỉ người phụ trách biên mục toàn trường đổi được phần này.</p>}
      <div className="grid">
        <Field id="khoa" label="Khoa" error={problem?.fields?.orgUnit} hint="Khoa của khoá luận, luận văn, hoặc khoa biên soạn giáo trình. Bạn đọc lọc được theo khoa.">
          {(aria) => (
            <select {...aria} value={orgUnit} disabled={!editable} onChange={(e) => { setOrgUnit(e.target.value); setMessage(''); }}>
              <option value="">Không thuộc khoa nào</option>
              {units.map(({ code, name }) => <option key={code} value={code}>{name.vi}</option>)}
              {orgUnit && !current && <option value={orgUnit}>{orgUnit} (đã ngừng dùng)</option>}
            </select>
          )}
        </Field>
      </div>
      <fieldset className="checks">
        <legend>Bộ sưu tập</legend>
        {rows.length === 0 && <p className="muted">Trường chưa có bộ sưu tập nào. <a href="/bien-muc/bo-suu-tap">Tạo bộ sưu tập</a></p>}
        {rows.map(({ collection, depth }) => (
          <label key={collection.id} style={{ paddingLeft: `${depth * 28}px` }}>
            <input type="checkbox" disabled={!editable} checked={chosen.has(collection.id)}
              onChange={(e) => { const next = new Set(chosen); if (e.target.checked) next.add(collection.id); else next.delete(collection.id); setChosen(next); setMessage(''); }} />
            <span>{collection.name.vi} <span className="muted">({collection.code})</span></span>
          </label>
        ))}
      </fieldset>
      {problem && !problem.fields && <p className="error" role="alert">{explain(problem)}</p>}
      {problem?.fields?.collections && <p className="error" role="alert">{problem.fields.collections}</p>}
      <p role="status" className="good">{message}</p>
      {editable && <button type="button" className={dirty ? 'main' : undefined} disabled={busy || !dirty} onClick={() => void save()}>Lưu khoa và bộ sưu tập</button>}
    </section>
  );
}
