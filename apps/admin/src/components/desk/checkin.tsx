'use client';
import { useState } from 'react';
import { date, deskSend, money, nameOf } from '../../lib/desk-client';
import { explain } from '../../lib/send';
import { WAITING } from '../../lib/offline/lend-by-card';
import { QueuePanel } from '../../lib/offline/queue-panel';
import { type DeskMode, recorder, useDeskMode, useQueue } from '../../lib/offline/use-offline';
import { ScanBox } from './scan-box';

interface Returned {
  returned: boolean; barcode: string; title: string; message?: string; borrower?: string; daysLate?: number; fine?: number;
  hold?: { fullName: string; code: string | null; pickupUntil: string } | null;
  sendTo?: { library: Record<string, string>; fullName: string | null } | null;
}
interface Row { key: number; barcode: string; result: Returned | null; problem: string; waiting?: boolean }

/** Trả sách ở bất kỳ cơ sở nào: chỉ cần quét. Phiếu "Giữ cho …" nổi bật để kẹp vào sách. */
export function Checkin({ mode }: { mode: DeskMode }) {
  const { active, unsupported } = useDeskMode(mode);
  const queue = useQueue(mode.staff);
  const [rows, setRows] = useState<Row[]>([]);
  const take = async (barcode: string) => {
    const reply = active ? await recorder(mode.staff)<Returned>({ kind: 'checkin', barcode }) : await deskSend<Returned>('POST', 'checkins', { barcode });
    if (!reply) return setRows((list) => [{ key: Date.now(), barcode, result: null, problem: '', waiting: true }, ...list]);
    setRows((list) => [{ key: Date.now(), barcode, result: reply.ok ? reply.data : null, problem: reply.ok ? '' : explain(reply.problem) }, ...list]);
  };
  return (
    <>
      {unsupported && <p className="muted">Trình duyệt này chưa ghi được khi mất mạng. Hãy dùng bản mới của Chrome, Edge hoặc Firefox, qua HTTPS.</p>}
      <QueuePanel queue={queue} staff={mode.staff} />
      <ScanBox id="quet-tra" label="Quét sách được trả" onScan={take} />
      <ul className="scans returns" aria-live="polite" aria-label="Sách vừa nhận">
        {rows.map(({ key, barcode, result, problem, waiting }) => (
          <li key={key} className={waiting ? 'late' : !result ? 'no' : result.hold || result.sendTo ? 'hold' : result.fine ? 'late' : 'ok'}>
            <strong>{barcode}</strong>{' '}
            {waiting ? WAITING : !result ? problem : !result.returned ? `${result.title}: ${result.message}` : (
              <>
                {result.title}, {result.borrower} trả.{' '}
                {result.daysLate ? `Trễ ${result.daysLate} ngày, phạt ${money(result.fine ?? 0)}.` : 'Đúng hạn.'}
                {result.sendTo && (
                  <span className="slip">
                    Đặt riêng ra: gửi sang {nameOf(result.sendTo.library)}{result.sendTo.fullName ? ` cho ${result.sendTo.fullName}` : ' (trả về cơ sở chủ)'}.
                    Gửi đi rồi bấm “Đã gửi” ở màn hình <a href="/quay/dieu-chuyen">Điều chuyển</a>.
                  </span>
                )}
                {result.hold && (
                  <span className="slip">
                    Đặt riêng ra: giữ cho {result.hold.fullName}{result.hold.code && ` (${result.hold.code})`} đến hết {date(result.hold.pickupUntil)}
                  </span>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {rows.length === 0 && <p className="muted">Chưa nhận cuốn nào trong lượt này.</p>}
    </>
  );
}
