'use client';
import styles from './authority.module.css';
import { others, useHits } from './use-hits';

const KINDS = ['person', 'organization'] as const;

/**
 * Dưới ô tên người ở biểu mẫu biên mục: tên chuẩn đang nối, hoặc gợi ý để nối. Không bao giờ tự nối, kể cả khi trùng hẳn tên:
 * hai người trùng tên là chuyện thường.
 */
export function NameLink({ name, linked, onLink }: { name: string; linked: { id: string; label: string } | null; onLink: (to: { id: string; label: string } | null) => void }) {
  const hits = useHits(name, KINDS, linked === null);
  if (linked) {
    return (
      <p className={styles.linked}>
        <span>Đã nối tên chuẩn: <a href={`/authority/${linked.id}`} target="_blank" rel="noreferrer">{linked.label}</a></span>
        <button type="button" onClick={() => onLink(null)} aria-label={`Bỏ nối ${name} với tên chuẩn ${linked.label}`}>Bỏ nối</button>
      </p>
    );
  }
  if (hits.length === 0) return null;
  return (
    <div className={styles.suggest}>
      <p>Có tên chuẩn gần giống. Đúng người thì bấm để nối, tên bạn gõ vẫn giữ nguyên:</p>
      <ul className={styles.hits} aria-label={`Tên chuẩn cho ${name}`}>
        {hits.slice(0, 5).map((hit) => (
          <li key={hit.id}>
            <button type="button" onClick={() => onLink({ id: hit.id, label: hit.label })}>
              {hit.label}{hit.exact && ' (trùng tên)'}<small>{[others(hit.variants), hit.uri].filter(Boolean).join(' · ')}</small>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
