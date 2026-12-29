'use client';
import { EmptyState, Notice, Tag } from '@unilib/ui';
import { useCallback, useEffect, useState } from 'react';
import { Field } from '../../components/field';
import { when } from '../../lib/cataloging';
import { explain, sendTo } from '../../lib/send';
import { type CollectionOption, EXPORT_STATUS, type Job, type Status } from './types';

const POLL_MS = 3_000;
const FORMATS = [['csv', 'CSV'], ['json', 'JSON'], ['xml', 'XML']] as const;

/** Chữ thụt theo cấp của bộ sưu tập trong ô chọn. */
export function collectionLabels(all: readonly CollectionOption[]): { code: string; label: string }[] {
  const children = new Map<string | null, CollectionOption[]>();
  for (const item of all) children.set(item.parentId, [...(children.get(item.parentId) ?? []), item]);
  const out: { code: string; label: string }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const item of children.get(parent) ?? []) {
      out.push({ code: item.code, label: `${'— '.repeat(depth)}${item.name.vi} (${item.code}, ${item.records.toLocaleString('vi-VN')} tài liệu)` });
      walk(item.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** Tab Xuất: chọn bộ sưu tập, tải metadata ngay hoặc xếp hàng xuất gói kèm tệp gốc. */
export function ExportPanel({ collections, jobs: first, status }: { collections: CollectionOption[]; jobs: Job[]; status: Status }) {
  const options = collectionLabels(collections);
  const [code, setCode] = useState('');
  const [children, setChildren] = useState(true);
  const [mode, setMode] = useState<'metadata' | 'package'>('metadata');
  const [jobs, setJobs] = useState(first);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const off = !status.enabled;

  const reload = useCallback(async () => {
    setLoading(true);
    const sent = await sendTo<Job[]>('nhap-xuat', 'GET', 'exports');
    setLoading(false);
    if (sent.ok) {
      setJobs(sent.data);
      setError('');
    } else setError(explain(sent.problem));
  }, []);
  const active = jobs.some(({ status: s }) => s === 'queued' || s === 'running');
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [active, reload]);

  async function start() {
    if (!code || busy) return;
    setBusy(true);
    setError('');
    const sent = await sendTo<Job>('nhap-xuat', 'POST', 'exports', { collection: code, children, files: true });
    setBusy(false);
    if (!sent.ok) return setError(explain(sent.problem));
    setJobs((all) => [sent.data, ...all]);
  }
  const query = new URLSearchParams({ collection: code, children: String(children) });

  return (
    <>
      {off && <Notice tone="warn">Tính năng nhập/xuất hàng loạt đang tắt. Quản trị trường bật ở mục Tính năng.</Notice>}
      {!off && !status.exportDirReady && mode === 'package' && (
        <Notice tone="warn">Máy chủ chưa đặt thư mục chứa gói xuất (BULK_DIR), nên chưa xuất gói kèm tệp được. Xuất chỉ metadata vẫn dùng được.</Notice>
      )}
      <section className="panel" aria-labelledby="xuat-chon">
        <h2 id="xuat-chon">Chọn nội dung cần xuất</h2>
        {options.length === 0
          ? <EmptyState title="Chưa có bộ sưu tập nào" action={<a className="ul-btn" href="/bien-muc/bo-suu-tap">Tạo bộ sưu tập</a>}>Mỗi lần xuất lấy một bộ sưu tập. Hãy tạo bộ sưu tập và xếp tài liệu vào đó trước.</EmptyState>
          : (
            <>
              <div className="grid">
                <Field id="bo-suu-tap" label="Bộ sưu tập" hint="Chỉ tài liệu đã công bố mới vào gói.">
                  {(aria) => (
                    <select {...aria} value={code} disabled={off} onChange={(e) => setCode(e.target.value)}>
                      <option value="">Chọn bộ sưu tập…</option>
                      {options.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
                    </select>
                  )}
                </Field>
                <fieldset>
                  <legend>Phạm vi và nội dung</legend>
                  <label><input type="checkbox" checked={children} disabled={off} onChange={(e) => setChildren(e.target.checked)} /> Bao gồm các bộ sưu tập con</label>
                  <label><input type="radio" name="che-do" checked={mode === 'metadata'} disabled={off} onChange={() => setMode('metadata')} /> Chỉ metadata, tải ngay (CSV, JSON, XML)</label>
                  <label><input type="radio" name="che-do" checked={mode === 'package'} disabled={off} onChange={() => setMode('package')} /> Gói kèm tệp gốc (UniLib SAF, chạy nền)</label>
                </fieldset>
              </div>
              {mode === 'metadata' ? (
                <div className="row-buttons">
                  {FORMATS.map(([format, label]) => code && !off
                    ? <a key={format} className="ul-btn" href={`/api/nhap-xuat/metadata?${query}&format=${format}`} download>Tải {label}</a>
                    : <span key={format} className="ul-btn" aria-disabled="true">Tải {label}</span>)}
                </div>
              ) : (
                <div className="row-buttons">
                  <button type="button" className="main" disabled={!code || off || busy || !status.exportDirReady} onClick={() => void start()}>
                    {busy ? 'Đang xếp hàng…' : 'Xuất gói'}
                  </button>
                </div>
              )}
              <p className="muted">Tệp gốc chỉ vào gói khi chính bạn được tải về theo quyền đọc hiện hành; tài liệu đóng hay chỉ dành cho nhóm khác bị bỏ qua và ghi trong manifest.json. Gói nằm trên máy chủ (không tải qua trình duyệt); người vận hành lấy ra bằng công cụ của máy chủ.</p>
            </>
          )}
        {error && (
          <p className="error" role="alert">{error} <button type="button" onClick={() => void reload()}>Thử lại</button></p>
        )}
      </section>

      <section className="panel" aria-labelledby="xuat-hang-doi" aria-busy={loading}>
        <h2 id="xuat-hang-doi">Hàng đợi xuất gói</h2>
        {jobs.length === 0
          ? <EmptyState title="Chưa có lần xuất nào">Chọn bộ sưu tập, chọn “Gói kèm tệp gốc” rồi bấm Xuất gói. Việc chạy nền, trang này tự cập nhật.</EmptyState>
          : (
            <ul className="records" aria-live="polite">
              {jobs.map((job) => (
                <li key={job.id}>
                  <div>
                    <h3>{job.name}{job.options.children ? ' (kèm bộ con)' : ''}</h3>
                    <p>{job.by}, {when(job.createdAt)}{job.finishedAt && ` · xong ${when(job.finishedAt)}`}</p>
                    {(job.status === 'running' || job.status === 'queued') && (
                      <p><progress max={Math.max(job.total, 1)} value={job.processed} aria-label={`Đã xuất ${job.processed} trên ${job.total} mục`} /> {job.processed}/{job.total} mục</p>
                    )}
                    {job.status === 'done' && job.destPath && (
                      <>
                        <p>Thư mục trên máy chủ: <code>{job.destPath}</code></p>
                        <p>SHA-256 của manifest-sha256.txt: <code>{job.manifestSha256}</code></p>
                      </>
                    )}
                    {job.error && <p className="error">{job.error}</p>}
                  </div>
                  <Tag tone={EXPORT_STATUS[job.status].tone}>{EXPORT_STATUS[job.status].label}</Tag>
                </li>
              ))}
            </ul>
          )}
      </section>
    </>
  );
}
