'use client';

import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  approve, cancelPending, cancelReset, type DeviceInfo, type DevicesView, getPending, listDevices, makePrimary, type Pending, pollRegistration,
  registerThisDevice, removeDevice, requestReset,
} from '../../lib/offline/device';
import { limitChoices, purgeIfStale, type Usage, usage } from '../../lib/offline/cache';
import { MB } from '../../lib/offline/policy';
import { clearCache, deleteBook, forgetDevice, getDevice, type DeviceRecord, setSettings } from '../../lib/offline/store';

const when = new Intl.DateTimeFormat('vi', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' });
const size = (bytes: number) => (bytes >= 1024 * MB ? `${(bytes / (1024 * MB)).toFixed(1)} GB` : `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`);
const REASONS: Record<string, string> = {
  too_many: 'Đã đủ số máy được đăng ký. Hãy gỡ bớt một máy rồi thử lại.',
  too_many_devices: 'Đã đủ số máy được đăng ký. Hãy gỡ bớt một máy rồi thử lại.',
  too_many_changes: 'Bạn đã đổi máy quá nhiều lần trong 30 ngày. Hãy thử lại sau hoặc nhờ thủ thư.',
  bad_code: 'Mã chưa đúng.',
  locked: 'Nhập sai mã quá nhiều lần, yêu cầu này đã bị khoá. Hãy xin lại trên máy mới.',
  disabled: 'Trường chưa bật đọc offline.',
};
const say = (reason: string | undefined) => (reason && REASONS[reason]) ?? 'Chưa thực hiện được, bạn thử lại sau ít phút.';

/** Quản lý thiết bị và dung lượng đọc offline. Mọi việc cần khoá của máy nên chạy ở trình duyệt. */
export function OfflinePanel() {
  const [view, setView] = useState<DevicesView | null | undefined>(undefined);
  const [local, setLocal] = useState<DeviceRecord | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [space, setSpace] = useState<Usage | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const live = useRef(true);

  const refresh = useCallback(async () => {
    const purged = await purgeIfStale().catch(() => false);
    let current = await getDevice().catch(() => undefined) ?? null;
    const devices = await listDevices().catch(() => null);
    // Máy này mang khoá của một thiết bị không còn trong sổ của bạn (đã gỡ, hoặc của người khác): bỏ khoá và đệm.
    if (devices && current && !devices.devices.some(({ id }) => id === current?.id)) {
      await forgetDevice().catch(() => {});
      current = null;
    }
    if (!live.current) return;
    setView(devices);
    setLocal(current);
    setPending((await getPending().catch(() => undefined)) ?? null);
    setSpace(await usage().catch(() => null));
    if (purged) setMessage('Đã xoá phần đã lưu vì quá 30 ngày máy này chưa gặp mạng.');
  }, []);

  useEffect(() => {
    live.current = true;
    void refresh();
    return () => {
      live.current = false;
    };
  }, [refresh]);

  // Máy đang chờ duyệt hỏi lại vài giây một lần; máy chính thì xem có yêu cầu mới không.
  useEffect(() => {
    const asked = pending || view?.devices.some(({ id, primary }) => primary && id === local?.id);
    if (!asked) return;
    const timer = setInterval(() => {
      if (pending) void pollRegistration().then((state) => (state === 'pending' ? undefined : refresh()));
      else void refresh();
    }, 5_000);
    return () => clearInterval(timer);
  }, [pending, view, local, refresh]);

  const act = async (work: () => Promise<string | void>) => {
    setBusy(true);
    setMessage('');
    try {
      const said = await work();
      if (said) setMessage(said);
    } catch {
      setMessage('Chưa thực hiện được, bạn thử lại sau ít phút.');
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  if (view === undefined) return <p className="muted" role="status">Đang tải…</p>;
  if (view === null) return <p className="muted">Chưa lấy được danh sách thiết bị. Bạn thử lại sau.</p>;

  const mine = view.devices.find(({ id }) => id === local?.id);
  const isPrimary = mine?.primary === true;
  const full = view.devices.length >= view.limit;

  return (
    <div className="offline-panel">
      <p role="status" aria-live="polite" className={message ? 'notice' : undefined}>{message}</p>

      <section aria-labelledby="off-may">
        <h3 id="off-may">Thiết bị của bạn ({view.devices.length}/{view.limit})</h3>
        {view.devices.length === 0 && <p className="muted">Chưa có máy nào. Máy đầu tiên bạn đăng ký sẽ là máy chính.</p>}
        <ul>
          {view.devices.map((device) => (
            <DeviceRow
              key={device.id} device={device} here={device.id === local?.id} canManage={isPrimary} busy={busy}
              onRemove={() => confirm(`Gỡ máy "${device.name}"? Phần đã lưu trên máy đó sẽ bị xoá ở lần mở sau.`) && act(async () => {
                const done = await removeDevice(device.id);
                if (!done.ok) return say(done.reason);
              })}
              onPrimary={() => act(async () => {
                const done = await makePrimary(device.id);
                if (!done.ok) return say(done.reason);
              })}
            />
          ))}
        </ul>

        {isPrimary && view.requests.length > 0 && (
          <div>
            <h4>Máy đang xin đăng ký</h4>
            <ul>{view.requests.map((request) => <Request key={request.id} name={request.name} busy={busy} onApprove={(code) => act(async () => {
              const done = await approve(request.id, code);
              return done.ok ? 'Đã duyệt máy mới.' : say(done.reason);
            })} />)}</ul>
          </div>
        )}

        {!local && !pending && (
          <Register disabled={busy || full} full={full} onRegister={(name) => act(async () => {
            const done = await registerThisDevice(name);
            if (done.status === 'error') return say(done.reason);
            if (done.status === 'active') return 'Đã đăng ký máy này, đây là máy chính của bạn.';
          })} />
        )}

        {pending?.resetAt && (
          <div role="status">
            <p>Đã xin đặt lại. Sau {when.format(new Date(pending.resetAt))}, mọi máy cũ sẽ bị gỡ và máy này thành máy chính. Thư viện đã gửi email báo cho bạn.</p>
            <button type="button" className="button" disabled={busy} onClick={() => act(async () => { await cancelReset(); })}>Huỷ yêu cầu</button>
          </div>
        )}

        {pending && !pending.resetAt && (
          <div role="status">
            <p>Nhập mã này trên <b>máy chính</b> của bạn (Tài khoản → Đọc offline) trong vòng 15 phút:</p>
            <p><span className="code" aria-label={`Mã ${pending.code.split('').join(' ')}`}>{pending.code}</span></p>
            <button type="button" className="button" disabled={busy} onClick={() => act(async () => { await cancelPending(); })}>Huỷ yêu cầu</button>
          </div>
        )}

        <Reset view={view} registered={Boolean(mine)} busy={busy}
          onReset={() => confirm('Sau 24 giờ, mọi máy cũ sẽ bị gỡ và máy bạn đăng ký tiếp theo thành máy chính. Bạn có chắc không?') && act(async () => {
            const done = await requestReset(`Thiết bị mới ${new Date().toLocaleDateString('vi-VN')}`);
            return done.ok ? 'Đã ghi nhận. Thư viện sẽ gửi email báo cho bạn.' : say(done.reason);
          })}
          onCancel={() => act(async () => ((await cancelReset()) ? 'Đã huỷ yêu cầu đặt lại.' : 'Chỉ máy đã đăng ký mới huỷ được yêu cầu này.'))} />
      </section>

      {mine && space && (
        <Storage space={space} busy={busy} onChange={(patch) => act(async () => { await setSettings(patch); })}
          onDelete={(fileId) => act(async () => { await deleteBook(fileId); })}
          onClear={() => confirm('Xoá toàn bộ phần đã lưu trên máy này?') && act(async () => { await clearCache(); })} />
      )}
    </div>
  );
}

function DeviceRow({ device, here, canManage, busy, onRemove, onPrimary }: {
  device: DeviceInfo; here: boolean; canManage: boolean; busy: boolean; onRemove: () => unknown; onPrimary: () => unknown;
}) {
  return (
    <li className="row">
      <div className="grow">
        <span className="name">{device.name}</span>
        {device.primary && <span className="badge">Máy chính</span>}
        {here && <span className="badge">Máy này</span>}
        <div className="muted">Dùng lần cuối {when.format(new Date(device.lastSeenAt))}</div>
      </div>
      {canManage && !device.primary && (
        <button type="button" className="button" disabled={busy} onClick={onPrimary}>Đặt làm máy chính</button>
      )}
      {(canManage ? !device.primary || here : here) && (
        <button type="button" className="button danger" disabled={busy} onClick={onRemove}>Gỡ{here ? ' máy này' : ''}</button>
      )}
    </li>
  );
}

function Request({ name, busy, onApprove }: { name: string; busy: boolean; onApprove: (code: string) => unknown }) {
  const [code, setCode] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onApprove(code.trim());
    setCode('');
  };
  return (
    <li className="row">
      <form onSubmit={submit} className="inline">
        <span className="grow name">{name}</span>
        <label>Mã 6 số hiện trên máy đó
          <input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} required />
        </label>
        <button type="submit" className="button primary" disabled={busy || code.length !== 6}>Duyệt</button>
      </form>
    </li>
  );
}

function Register({ disabled, full, onRegister }: { disabled: boolean; full: boolean; onRegister: (name: string) => unknown }) {
  const [name, setName] = useState('');
  useEffect(() => setName(guess()), []);
  return (
    <form onSubmit={(event) => { event.preventDefault(); onRegister(name.trim()); }}>
      <label>Tên máy này
        <input type="text" value={name} maxLength={60} required onChange={(event) => setName(event.target.value)} />
      </label>
      <button type="submit" className="button primary" disabled={disabled || name.trim() === ''}>Dùng offline trên máy này</button>
      {full && <p className="bad" role="alert">Đã đủ số máy được đăng ký, hãy gỡ bớt một máy trước.</p>}
    </form>
  );
}

function Reset({ view, registered, busy, onReset, onCancel }: {
  view: DevicesView; registered: boolean; busy: boolean; onReset: () => unknown; onCancel: () => unknown;
}) {
  if (view.reset) {
    return (
      <div role="status">
        <p>Đã yêu cầu đặt lại thiết bị, có hiệu lực lúc {when.format(new Date(view.reset.effectiveAt))}. Nếu không phải bạn yêu cầu, hãy huỷ.</p>
        {registered && <button type="button" className="button" disabled={busy} onClick={onCancel}>Huỷ yêu cầu đặt lại</button>}
      </div>
    );
  }
  if (view.devices.length === 0) return null;
  return (
    <p>
      <button type="button" className="button" disabled={busy} onClick={onReset}>Tôi không còn máy chính</button>
      <span className="muted"> Sau 24 giờ mọi máy cũ bị gỡ. Hoặc mang thẻ tới quầy để thủ thư đặt lại ngay.</span>
    </p>
  );
}

function Storage({ space, busy, onChange, onDelete, onClear }: {
  space: Usage; busy: boolean; onChange: (patch: { enabled?: boolean; limitMb?: number }) => unknown; onDelete: (fileId: string) => unknown; onClear: () => unknown;
}) {
  const { settings, used, limit, free, books } = space;
  const choices = limitChoices(settings.maxMb);
  const squeezed = limit < Math.min(settings.limitMb, settings.maxMb) * MB;
  return (
    <section aria-labelledby="off-dungluong">
      <h3 id="off-dungluong">Dung lượng đọc offline trên máy này</h3>
      <label className="check">
        <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(event) => onChange({ enabled: event.target.checked })} />
        Lưu trang đã đọc để lần sau đọc nhanh
      </label>
      <p>Đã dùng <b>{size(used)}</b> trên mức tối đa <b>{size(limit)}</b>{free !== null && <> · trình duyệt còn khoảng {size(free)} trống</>}.</p>
      <progress className="meter" max={Math.max(limit, 1)} value={Math.min(used, limit)} aria-label="Dung lượng đã dùng" />
      <p><label>Mức tối đa cho máy này
        <select value={choices.includes(settings.limitMb) ? settings.limitMb : choices[choices.length - 1]} disabled={busy}
          onChange={(event) => onChange({ limitMb: Number(event.target.value) })}>
          {choices.map((mb) => <option key={mb} value={mb}>{mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`}</option>)}
        </select>
      </label></p>
      {squeezed && <p className="muted">Trình duyệt hiện cho ít chỗ hơn mức bạn chọn nên máy này đang dùng mức nhỏ hơn.</p>}
      <p className="muted">Khi đầy, tài liệu lâu không đọc nhất sẽ được xoá trước.</p>
      {books.length === 0 ? <p className="muted">Chưa lưu tài liệu nào.</p> : (
        <ul>
          {[...books].sort((a, b) => b.lastRead - a.lastRead).map((book) => (
            <li className="row" key={book.fileId}>
              <div className="grow">
                <span className="name">{book.title || 'Tài liệu'}</span>
                <div className="muted">{size(book.bytes)} · {book.pages} trang · đọc lần cuối {when.format(new Date(book.lastRead))}</div>
              </div>
              <button type="button" className="button danger" disabled={busy} onClick={() => onDelete(book.fileId)}>Xoá</button>
            </li>
          ))}
        </ul>
      )}
      {books.length > 0 && <button type="button" className="button danger" disabled={busy} onClick={onClear}>Xoá tất cả</button>}
    </section>
  );
}

/** Tên gợi ý cho máy này, bạn đọc sửa được. */
function guess(): string {
  const agent = navigator.userAgent;
  const os = /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iPhone/iPad' : /Windows/.test(agent) ? 'Windows' : /Mac/.test(agent) ? 'Mac' : /Linux/.test(agent) ? 'Linux' : 'Máy';
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : '';
  return `${os}${browser ? ` · ${browser}` : ''}`;
}
