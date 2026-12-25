'use client';
import { useState } from 'react';
import { when } from '../desk-client';
import { adviceFor } from './advice';
import type { Slip, Staff } from './store';
import { dismiss, resend, sync, takeOver } from './sync';
import type { Queue } from './use-offline';

/** Trạng thái hàng đợi và các lượt cần thủ thư xử lý. Hàng đợi trống thì không hiện gì. */
export function QueuePanel({ queue, staff }: { queue: Queue; staff: Staff }) {
  const { waiting, attention, others, sent, pause, syncing } = queue;
  return (
    <>
      <div role="status" className={waiting ? 'queue waiting' : 'queue'}>
        {waiting > 0 && (
          <>
            <p>
              <strong>{syncing ? `Đang gửi lên máy chủ, còn ${waiting} lượt.` : `${waiting} lượt đang giữ ở máy này.`}</strong>{' '}
              {!syncing && (pause === 'login' ? <>Phiên làm việc đã hết. <a href="/api/auth/login?ve=/quay">Đăng nhập lại</a> để gửi.</>
                : pause === 'other-staff' ? <>Đang đăng nhập bằng tài khoản khác. <a href="/quay">Tải lại trang</a> để gửi đúng tên người ghi.</>
                  : 'Chưa nối được máy chủ. Cứ quét tiếp, có mạng máy sẽ tự gửi.')}
            </p>
            {!syncing && <button type="button" onClick={() => sync(staff)}>Đồng bộ ngay</button>}
          </>
        )}
        {waiting === 0 && sent > 0 && <p className="good">Đã đồng bộ xong {sent} lượt ghi lúc mất mạng.</p>}
      </div>
      {others.map(({ owner, name, count }) => (
        <div key={owner} className="queue waiting">
          <p><strong>{count} lượt do {name} ghi chưa được gửi.</strong> Tốt nhất là {name} đăng nhập lại ở máy này. Không được thì bạn gửi thay, lượt ghi sẽ đứng tên bạn.</p>
          <button type="button" onClick={() => takeOver(owner, staff)}>Đồng bộ thay {name}</button>
        </div>
      ))}
      {attention.length > 0 && (
        <section className="attention" aria-labelledby="can-xu-ly">
          <h2 id="can-xu-ly">Cần xử lý ({attention.length})</h2>
          <p className="hint">Các lượt ghi lúc mất mạng mà máy chủ không nhận, hoặc nhận rồi nhưng còn việc phải làm tay.</p>
          <ul className="records">{attention.map((slip) => <Row key={slip.seq} slip={slip} staff={staff} />)}</ul>
        </section>
      )}
    </>
  );
}

/** Máy chủ đã nhận trả các lượt này rồi, gửi lại không có ích. */
const RECORDED = ['hold', 'transfer', 'late_sync', 'not_on_loan'];

function Row({ slip, staff }: { slip: Slip; staff: Staff }) {
  const [busy, setBusy] = useState(false);
  const act = (work: (slip: Slip, staff: Staff) => Promise<void>) => async () => {
    setBusy(true);
    await work(slip, staff).catch(console.error);
    setBusy(false);
  };
  const { kind, barcode, card, name, at, code, text, ownerName } = slip;
  const advice = adviceFor(code);
  return (
    <li aria-label={`Lượt ${barcode}`}>
      <div>
        <strong>{kind === 'checkout' ? `Cho ${name ?? card} mượn ${barcode}` : `Nhận trả ${barcode}`}</strong>
        <p>Quét lúc {when(at)}, {ownerName}</p>
        <p className="error">{text}</p>
        {advice && <p>{advice}</p>}
      </div>
      <div className="row-buttons">
        {!RECORDED.includes(code ?? '') && <button type="button" disabled={busy} onClick={act(resend)} aria-label={`Gửi lại ${barcode}`}>Gửi lại</button>}
        <button type="button" disabled={busy} onClick={act(dismiss)} aria-label={`Đã xử lý ${barcode}`}>Đã xử lý</button>
      </div>
    </li>
  );
}
