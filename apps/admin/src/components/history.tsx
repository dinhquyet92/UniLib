import { FIELDS, type HistoryEntry, show, when } from '../lib/cataloging';

const ACTIONS: Record<string, string> = {
  'catalog.instance.create': 'tạo biểu ghi', 'catalog.instance.import': 'nhập từ tệp MARC', 'catalog.instance.update': 'sửa thông tin',
  'catalog.instance.update_marc': 'sửa MARC', 'catalog.instance.publish': 'công bố', 'catalog.instance.withdraw': 'gỡ khỏi cổng',
  'catalog.item.add': 'thêm bản in', 'catalog.item.update': 'sửa bản in',
};

export function History({ entries }: { entries: HistoryEntry[] }) {
  return (
    <section className="panel">
      <h2>Lịch sử sửa</h2>
      {entries.length === 0 && <p className="muted">Chưa có thay đổi nào được ghi lại.</p>}
      <ol className="history">
        {entries.map(({ at, by, action, detail }, i) => (
          <li key={i}>
            <p><strong>{by ?? 'Hệ thống'}</strong> {ACTIONS[action] ?? action} <span className="muted">{when(at)}</span></p>
            <Detail detail={detail} />
          </li>
        ))}
      </ol>
    </section>
  );
}

function Detail({ detail }: { detail: Record<string, unknown> }) {
  const changes = Object.entries((detail.changes ?? {}) as Record<string, { from: unknown; to: unknown }>);
  const lines = (name: string) => (Array.isArray(detail[name]) ? (detail[name] as string[]) : []);
  const barcodes = lines('barcodes');
  const marc = [...lines('removed').map((line) => `− ${line}`), ...lines('added').map((line) => `+ ${line}`)];
  return (
    <>
      {typeof detail.file === 'string' && <p className="muted">Tệp {detail.file}</p>}
      {typeof detail.barcode === 'string' && <p className="muted">Bản {detail.barcode}</p>}
      {barcodes.length > 0 && <p className="muted">{barcodes.slice(0, 10).join(', ')}{barcodes.length > 10 && ` và ${barcodes.length - 10} bản khác`}</p>}
      {changes.length > 0 && (
        <ul>
          {changes.map(([field, { from, to }]) => (
            <li key={field}>{FIELDS[field] ?? field}: <del>{show(field, from)}</del> <span aria-hidden="true">→</span><span className="visually-hidden">đổi thành</span> <ins>{show(field, to)}</ins></li>
          ))}
        </ul>
      )}
      {marc.length > 0 && <details><summary>{marc.length} dòng MARC thay đổi</summary><pre>{marc.join('\n')}</pre></details>}
    </>
  );
}
