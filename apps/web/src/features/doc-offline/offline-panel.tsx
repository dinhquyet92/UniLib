'use client';

import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { area, type Lang, locale } from '../../i18n';
import { docText } from '../../i18n/areas/doc';
import { useLang } from '../../i18n/use-lang';
import {
  approve, cancelPending, cancelReset, type DeviceInfo, type DevicesView, getPending, listDevices, makePrimary, type Pending, pollRegistration,
  registerThisDevice, removeDevice, requestReset,
} from '../../lib/offline/device';
import { limitChoices, purgeIfStale, type Usage, usage } from '../../lib/offline/cache';
import { MB } from '../../lib/offline/policy';
import { clearCache, deleteBook, forgetDevice, getDevice, type DeviceRecord, setSettings } from '../../lib/offline/store';

const whenIn = (lang: Lang) => new Intl.DateTimeFormat(locale(lang), { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' });
const size = (bytes: number) => (bytes >= 1024 * MB ? `${(bytes / (1024 * MB)).toFixed(1)} GB` : `${(bytes / MB).toFixed(bytes < 10 * MB ? 1 : 0)} MB`);
type Text = typeof docText.vi.offline;
const sayIn = (t: Text) => (reason: string | undefined) => (reason && t.reasons[reason]) ?? t.generic;

/** Quản lý thiết bị và dung lượng đọc offline. Mọi việc cần khoá của máy nên chạy ở trình duyệt. */
export function OfflinePanel({ lang: given }: { lang?: Lang }) {
  const lang = useLang(given);
  const t = area(lang, docText).offline;
  const say = sayIn(t);
  const when = whenIn(lang);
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
    if (purged) setMessage(t.purged);
  }, [t]);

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
      setMessage(t.generic);
    } finally {
      setBusy(false);
      await refresh();
    }
  };

  if (view === undefined) return <p className="muted" role="status">{t.loading}</p>;
  if (view === null) return <p className="muted">{t.listFailed}</p>;

  const mine = view.devices.find(({ id }) => id === local?.id);
  const isPrimary = mine?.primary === true;
  const full = view.devices.length >= view.limit;

  return (
    <div className="offline-panel">
      <p role="status" aria-live="polite" className={message ? 'notice' : undefined}>{message}</p>

      <section aria-labelledby="off-may">
        <h3 id="off-may">{t.devices(view.devices.length, view.limit)}</h3>
        {view.devices.length === 0 && <p className="muted">{t.noDevices}</p>}
        <ul>
          {view.devices.map((device) => (
            <DeviceRow
              key={device.id} t={t} when={when} device={device} here={device.id === local?.id} canManage={isPrimary} busy={busy}
              onRemove={() => confirm(t.confirmRemove(device.name)) && act(async () => {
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
            <h4>{t.requests}</h4>
            <ul>{view.requests.map((request) => <Request key={request.id} t={t} name={request.name} busy={busy} onApprove={(code) => act(async () => {
              const done = await approve(request.id, code);
              return done.ok ? t.approved : say(done.reason);
            })} />)}</ul>
          </div>
        )}

        {!local && !pending && (
          <Register t={t} disabled={busy || full} full={full} onRegister={(name) => act(async () => {
            const done = await registerThisDevice(name);
            if (done.status === 'error') return say(done.reason);
            if (done.status === 'active') return t.registered;
          })} />
        )}

        {pending?.resetAt && (
          <div role="status">
            <p>{t.resetAsked(when.format(new Date(pending.resetAt)))}</p>
            <button type="button" className="button" disabled={busy} onClick={() => act(async () => { await cancelReset(); })}>{t.cancelRequest}</button>
          </div>
        )}

        {pending && !pending.resetAt && (
          <div role="status">
            <p>{t.enterOn} <b>{t.primaryWord}</b> {t.enterAfter}</p>
            <p><span className="code" aria-label={t.codeLabel(pending.code.split('').join(' '))}>{pending.code}</span></p>
            <button type="button" className="button" disabled={busy} onClick={() => act(async () => { await cancelPending(); })}>{t.cancelRequest}</button>
          </div>
        )}

        <Reset t={t} when={when} view={view} registered={Boolean(mine)} busy={busy}
          onReset={() => confirm(t.confirmReset) && act(async () => {
            const done = await requestReset(t.newDevice(new Date().toLocaleDateString(lang === 'vi' ? 'vi-VN' : locale(lang))));
            return done.ok ? t.resetNoted : say(done.reason);
          })}
          onCancel={() => act(async () => ((await cancelReset()) ? t.resetCancelled : t.resetCancelDenied))} />
      </section>

      {mine && space && (
        <Storage t={t} when={when} space={space} busy={busy} onChange={(patch) => act(async () => { await setSettings(patch); })}
          onDelete={(fileId) => act(async () => { await deleteBook(fileId); })}
          onClear={() => confirm(t.confirmClear) && act(async () => { await clearCache(); })} />
      )}
    </div>
  );
}

function DeviceRow({ t, when, device, here, canManage, busy, onRemove, onPrimary }: {
  t: Text; when: Intl.DateTimeFormat; device: DeviceInfo; here: boolean; canManage: boolean; busy: boolean; onRemove: () => unknown; onPrimary: () => unknown;
}) {
  return (
    <li className="row">
      <div className="grow">
        <span className="name">{device.name}</span>
        {device.primary && <span className="badge">{t.primary}</span>}
        {here && <span className="badge">{t.here}</span>}
        <div className="muted">{t.lastSeen(when.format(new Date(device.lastSeenAt)))}</div>
      </div>
      {canManage && !device.primary && (
        <button type="button" className="button" disabled={busy} onClick={onPrimary}>{t.makePrimary}</button>
      )}
      {(canManage ? !device.primary || here : here) && (
        <button type="button" className="button danger" disabled={busy} onClick={onRemove}>{t.remove}{here ? t.removeHere : ''}</button>
      )}
    </li>
  );
}

function Request({ t, name, busy, onApprove }: { t: Text; name: string; busy: boolean; onApprove: (code: string) => unknown }) {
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
        <label>{t.codeFrom}
          <input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} required />
        </label>
        <button type="submit" className="button primary" disabled={busy || code.length !== 6}>{t.approve}</button>
      </form>
    </li>
  );
}

function Register({ t, disabled, full, onRegister }: { t: Text; disabled: boolean; full: boolean; onRegister: (name: string) => unknown }) {
  const [name, setName] = useState('');
  useEffect(() => setName(guess(t.os)), [t]);
  return (
    <form onSubmit={(event) => { event.preventDefault(); onRegister(name.trim()); }}>
      <label>{t.thisDevice}
        <input type="text" value={name} maxLength={60} required onChange={(event) => setName(event.target.value)} />
      </label>
      <button type="submit" className="button primary" disabled={disabled || name.trim() === ''}>{t.useHere}</button>
      {full && <p className="bad" role="alert">{t.full}</p>}
    </form>
  );
}

function Reset({ t, when, view, registered, busy, onReset, onCancel }: {
  t: Text; when: Intl.DateTimeFormat; view: DevicesView; registered: boolean; busy: boolean; onReset: () => unknown; onCancel: () => unknown;
}) {
  if (view.reset) {
    return (
      <div role="status">
        <p>{t.resetPending(when.format(new Date(view.reset.effectiveAt)))}</p>
        {registered && <button type="button" className="button" disabled={busy} onClick={onCancel}>{t.cancelReset}</button>}
      </div>
    );
  }
  if (view.devices.length === 0) return null;
  return (
    <p>
      <button type="button" className="button" disabled={busy} onClick={onReset}>{t.lostPrimary}</button>
      <span className="muted">{t.lostPrimaryHint}</span>
    </p>
  );
}

function Storage({ t, when, space, busy, onChange, onDelete, onClear }: {
  t: Text; when: Intl.DateTimeFormat; space: Usage; busy: boolean; onChange: (patch: { enabled?: boolean; limitMb?: number }) => unknown; onDelete: (fileId: string) => unknown; onClear: () => unknown;
}) {
  const { settings, used, limit, free, books } = space;
  const choices = limitChoices(settings.maxMb);
  const squeezed = limit < Math.min(settings.limitMb, settings.maxMb) * MB;
  return (
    <section aria-labelledby="off-dungluong">
      <h3 id="off-dungluong">{t.storage}</h3>
      <label className="check">
        <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(event) => onChange({ enabled: event.target.checked })} />
        {t.keep}
      </label>
      <p>{t.used} <b>{size(used)}</b> {t.ofMax} <b>{size(limit)}</b>{free !== null && t.free(size(free))}.</p>
      <progress className="meter" max={Math.max(limit, 1)} value={Math.min(used, limit)} aria-label={t.usedLabel} />
      <p><label>{t.maxForDevice}
        <select value={choices.includes(settings.limitMb) ? settings.limitMb : choices[choices.length - 1]} disabled={busy}
          onChange={(event) => onChange({ limitMb: Number(event.target.value) })}>
          {choices.map((mb) => <option key={mb} value={mb}>{mb >= 1024 ? `${mb / 1024} GB` : `${mb} MB`}</option>)}
        </select>
      </label></p>
      {squeezed && <p className="muted">{t.squeezed}</p>}
      <p className="muted">{t.evict}</p>
      {books.length === 0 ? <p className="muted">{t.noBooks}</p> : (
        <ul>
          {[...books].sort((a, b) => b.lastRead - a.lastRead).map((book) => (
            <li className="row" key={book.fileId}>
              <div className="grow">
                <span className="name">{book.title || t.book}</span>
                <div className="muted">{t.bookLine(size(book.bytes), book.pages, when.format(new Date(book.lastRead)))}</div>
              </div>
              <button type="button" className="button danger" disabled={busy} onClick={() => onDelete(book.fileId)}>{t.delete}</button>
            </li>
          ))}
        </ul>
      )}
      {books.length > 0 && <button type="button" className="button danger" disabled={busy} onClick={onClear}>{t.deleteAll}</button>}
    </section>
  );
}

/** Tên gợi ý cho máy này, bạn đọc sửa được. */
function guess(device: string): string {
  const agent = navigator.userAgent;
  const os = /Android/.test(agent) ? 'Android' : /iPhone|iPad/.test(agent) ? 'iPhone/iPad' : /Windows/.test(agent) ? 'Windows' : /Mac/.test(agent) ? 'Mac' : /Linux/.test(agent) ? 'Linux' : device;
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox' : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : '';
  return `${os}${browser ? ` · ${browser}` : ''}`;
}
