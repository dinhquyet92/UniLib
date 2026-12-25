'use client';
import { useState } from 'react';
import { explain, sendTo } from '../../lib/send';

export interface FeatureView {
  readonly key: string;
  readonly label: string;
  readonly about: string;
  readonly enabled: boolean;
}

/** Bật tắt từng tính năng của trường. Có hiệu lực ngay, không cần nút lưu chung. */
export function FeatureSwitches({ initial }: { initial: FeatureView[] }) {
  const [features, setFeatures] = useState(initial);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [problem, setProblem] = useState('');
  const flip = async ({ key, label, enabled }: FeatureView) => {
    setBusy(key);
    setMessage('');
    setProblem('');
    const sent = await sendTo<{ enabled: boolean }>('quan-tri-truong', 'PUT', `features/${key}`, { enabled: !enabled });
    setBusy('');
    if (!sent.ok) return setProblem(explain(sent.problem));
    setFeatures((all) => all.map((one) => (one.key === key ? { ...one, enabled: sent.data.enabled } : one)));
    setMessage(`Đã ${sent.data.enabled ? 'bật' : 'tắt'} “${label}”.`);
  };
  return (
    <>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <p role="status" className="good">{message}</p>
      <ul className="records">
        {features.map((feature) => (
          <li key={feature.key}>
            <div>
              <h2>{feature.label}</h2>
              <p>{feature.about}</p>
            </div>
            <div className="record-side">
              <span className={feature.enabled ? 'tag public' : 'tag'}>{feature.enabled ? 'Đang bật' : 'Đang tắt'}</span>
              <button type="button" disabled={busy !== ''} onClick={() => flip(feature)} aria-label={`${feature.enabled ? 'Tắt' : 'Bật'} ${feature.label}`}>
                {feature.enabled ? 'Tắt' : 'Bật'}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
