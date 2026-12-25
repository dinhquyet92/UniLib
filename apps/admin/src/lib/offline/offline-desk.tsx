'use client';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { LendByCard, ReturnOffline } from './lend-by-card';
import { QueuePanel } from './queue-panel';
import type { Staff } from './store';
import { supported } from './sync';
import { lastStaff, recorder, useQueue } from './use-offline';

/** Quầy khi mất mạng: trang này được giữ sẵn ở máy, nên không nhận dữ liệu nào từ máy chủ. */
export function OfflineDesk() {
  const [staff, setStaff] = useState<Staff | null | undefined>();
  useEffect(() => setStaff(supported() ? lastStaff() : null), []);
  if (staff === undefined) return null;
  if (staff === null) return <p className="alert" role="alert">Máy này chưa sẵn sàng ghi khi mất mạng: cần đăng nhập và mở màn hình Mượn sách lúc có mạng, trong vòng 12 giờ trở lại. Lúc này hãy ghi ra giấy.</p>;
  return <Desk staff={staff} />;
}

function Desk({ staff }: { staff: Staff }) {
  const [work, setWork] = useState<'lend' | 'return'>(() => (location.hash === '#tra' ? 'return' : 'lend'));
  const queue = useQueue(staff);
  const record = recorder(staff);
  return (
    <>
      <p className="muted">Đang ghi dưới tên {staff.name}. Có mạng trở lại thì mở <a href={work === 'lend' ? '/quay' : '/quay/tra'}>màn hình {work === 'lend' ? 'Mượn sách' : 'Trả sách'}</a> để làm việc như thường.</p>
      <QueuePanel queue={queue} staff={staff} />
      <div className="row-buttons work" role="group" aria-label="Việc đang làm">
        <button type="button" className={work === 'lend' ? 'main' : undefined} aria-pressed={work === 'lend'} onClick={() => setWork('lend')}>Mượn sách</button>
        <button type="button" className={work === 'return' ? 'main' : undefined} aria-pressed={work === 'return'} onClick={() => setWork('return')}>Trả sách</button>
      </div>
      {work === 'lend' ? <Lend record={record} /> : <ReturnOffline record={record} />}
    </>
  );
}

function Lend({ record }: { record: ReturnType<typeof recorder> }) {
  const [value, setValue] = useState('');
  const [card, setCard] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const open = (event: FormEvent) => {
    event.preventDefault();
    if (value.trim()) setCard(value.trim());
  };
  const done = () => {
    setCard(null);
    setValue('');
    requestAnimationFrame(() => box.current?.focus());
  };
  if (card) return <LendByCard key={card} card={card} record={record} onDone={done} />;
  return (
    <form className="scan" onSubmit={open}>
      <label htmlFor="the">Quét thẻ bạn đọc</label>
      <div className="with-button">
        <input id="the" ref={box} autoFocus autoComplete="off" maxLength={64} pattern="[^\s@]+" title="Mã trên thẻ, không có dấu cách" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Mã thẻ" />
        <button type="submit" className="main">Tiếp tục</button>
      </div>
    </form>
  );
}
