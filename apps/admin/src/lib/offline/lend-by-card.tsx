'use client';
import { useState } from 'react';
import { ScanBox } from '../../components/desk/scan-box';
import { explain } from '../send';
import { followUp } from './advice';
import type { Recorder } from './use-offline';

interface Line { key: string; barcode: string; kind: 'ok' | 'no' | 'late' | 'hold'; text: string }
export const WAITING = 'Đã ghi vào máy này, tự gửi khi có mạng';

/** Cho mượn khi chỉ có mã thẻ: không xem được tên, nợ hay số cuốn đang mượn. */
export function LendByCard({ card, record, onDone }: { card: string; record: Recorder; onDone: () => void }) {
  const [lines, setLines] = useState<Line[]>([]);
  const lend = async (barcode: string) => {
    const reply = await record<{ loan: { title: string } }>({ kind: 'checkout', barcode, card });
    const line = !reply ? { kind: 'late' as const, text: WAITING }
      : reply.ok ? { kind: 'ok' as const, text: `Đã cho mượn: ${reply.data.loan.title}` } : { kind: 'no' as const, text: reply.problem.message ?? explain(reply.problem) };
    setLines((list) => [{ key: crypto.randomUUID(), barcode, ...line }, ...list]);
  };
  return (
    <>
      <section className="patron" aria-labelledby="the-mat-mang">
        <div>
          <h2 id="the-mat-mang">Mã thẻ {card}</h2>
          <p>Chưa nối được máy chủ nên chưa kiểm được thẻ, nợ hay số cuốn đang mượn. Hãy đối chiếu thẻ với người mượn. Máy chủ sẽ xét khi có mạng, lượt không hợp lệ hiện ở “Cần xử lý”.</p>
        </div>
        <button type="button" onClick={onDone}>Bạn đọc khác</button>
      </section>
      <ScanBox id="quet-sach" label="Quét sách để cho mượn" onScan={lend} />
      <Lines lines={lines} />
    </>
  );
}

export function ReturnOffline({ record }: { record: Recorder }) {
  const [lines, setLines] = useState<Line[]>([]);
  const take = async (barcode: string) => {
    const reply = await record<{ title: string }>({ kind: 'checkin', barcode });
    const note = reply?.ok ? followUp({ kind: 'checkin', at: new Date().toISOString() }, reply.data) : null;
    const line = !reply ? { kind: 'late' as const, text: WAITING }
      : !reply.ok ? { kind: 'no' as const, text: reply.problem.message ?? explain(reply.problem) }
        : note ? { kind: 'hold' as const, text: note.text } : { kind: 'ok' as const, text: `Đã nhận trả: ${reply.data.title}` };
    setLines((list) => [{ key: crypto.randomUUID(), barcode, ...line }, ...list]);
  };
  return (
    <>
      <ScanBox id="quet-tra" label="Quét sách được trả" onScan={take} />
      <Lines lines={lines} />
    </>
  );
}

const Lines = ({ lines }: { lines: Line[] }) => (
  <ul className="scans" aria-live="polite" aria-label="Kết quả quét">
    {lines.map(({ key, barcode, kind, text }) => <li key={key} className={kind}><strong>{barcode}</strong> {text}</li>)}
  </ul>
);
