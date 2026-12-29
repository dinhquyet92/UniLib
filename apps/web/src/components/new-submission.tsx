'use client';

import { useState } from 'react';
import { area, type Lang } from '../i18n';
import { luanVan } from '../i18n/areas/luan-van';
import { explain, send } from '../lib/submissions';

/**
 * Chọn loại rồi tạo bản nháp; họ tên và khoa tự điền từ hồ sơ của trường. `askSecret`: hỏi bí mật nhà nước trước khi có ô nhập
 * nhan đề nào; trả lời "có" thì dừng ngay ở đây, không gửi gì đi.
 */
export function NewSubmission({ targets, askSecret, lang }: { targets: { id: string; label: string }[]; askSecret: boolean; lang: Lang }) {
  const t = area(lang, luanVan);
  const [target, setTarget] = useState(targets[0]?.id ?? '');
  const [secret, setSecret] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function start() {
    if (askSecret && secret === null) return setProblem(t.secretPick);
    setProblem(null);
    setBusy(true);
    const sent = await send<{ id: string }>('POST', '', { targetId: target, ...(askSecret && { stateSecret: secret }) });
    if (sent.ok) return window.location.assign(`/tai-khoan/luan-van/${sent.data.id}`);
    setBusy(false);
    setProblem(sent.problem.fields?.targetId ?? sent.problem.fields?.stateSecret ?? explain(sent.problem, lang));
  }
  const choice = (value: boolean, label: string) => (
    <label className="lv-choice">
      <input type="radio" name="lv-bi-mat" checked={secret === value} onChange={() => { setSecret(value); setProblem(null); }} />
      <span>{label}</span>
    </label>
  );
  return (
    <>
    {askSecret && (
      <fieldset>
        <legend>{t.secretAsk}</legend>
        <p className="lv-hint">{t.secretWarn}</p>
        {choice(false, t.secretNo)}
        {choice(true, t.secretYes)}
      </fieldset>
    )}
    {secret ? <p className="lv-alert" role="alert">{t.secretStop}</p> : (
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
    )}
    </>
  );
}
