'use client';
import { useState } from 'react';
import { Field } from '../../components/field';
import styles from './authority.module.css';
import { type Hit, type Kind, KIND_LABELS } from './types';
import { others, useHits } from './use-hits';

/** Ô tìm rồi chọn một tên chuẩn. */
export function AuthorityPicker({ id, label, hint, error, kinds, except, onPick }: {
  id: string; label: string; hint?: string; error?: string; kinds: readonly Kind[]; except?: string; onPick: (hit: Hit) => void;
}) {
  const [text, setText] = useState('');
  const hits = useHits(text, kinds).filter((hit) => hit.id !== except);
  return (
    <div>
      <Field id={id} label={label} hint={hint} error={error}>
        {(aria) => <input {...aria} type="search" value={text} maxLength={200} autoComplete="off" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} />}
      </Field>
      {hits.length > 0 && (
        <ul className={styles.hits} aria-label="Tên tìm thấy">
          {hits.map((hit) => (
            <li key={hit.id}>
              <button type="button" onClick={() => { setText(''); onPick(hit); }}>
                {hit.label}<small>{[KIND_LABELS[hit.kind], others(hit.variants), hit.uri].filter(Boolean).join(' · ')}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
