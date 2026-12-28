'use client';

import { useState } from 'react';
import { area, type Lang } from '../i18n';
import { luanVan } from '../i18n/areas/luan-van';
import { explain, send } from '../lib/submissions';

/** Chọn loại rồi tạo bản nháp; họ tên và khoa tự điền từ hồ sơ của trường. */
export function NewSubmission({ targets, lang }: { targets: { id: string; label: string }[]; lang: Lang }) {
  const t = area(lang, luanVan);
  const [target, setTarget] = useState(targets[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function start() {
    setBusy(true);
    const sent = await send<{ id: string }>('POST', '', { targetId: target });
    if (sent.ok) return window.location.assign(`/tai-khoan/luan-van/${sent.data.id}`);
    setBusy(false);
    setProblem(sent.problem.fields?.targetId ?? explain(sent.problem, lang));
  }
  return (
    <div className="lv-row">
      <div className="lv-field" style={{ flex: '1 1 280px', margin: 0 }}>
        <label htmlFor="lv-loai">{t.docType}</label>
        <select id="lv-loai" value={target} onChange={(e) => setTarget(e.target.value)}>
          {targets.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </div>
      <button type="button" className="main" disabled={busy || !target} onClick={start} style={{ alignSelf: 'flex-end' }}>{t.startDraft}</button>
      {problem && <p className="lv-error" role="alert" style={{ flexBasis: '100%' }}>{problem}</p>}
    </div>
  );
}
