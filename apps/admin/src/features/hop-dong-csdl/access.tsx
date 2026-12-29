'use client';
import { Notice } from '@unilib/ui';
import { type FormEvent, useState } from 'react';
import { Field } from '../../components/field';
import { type AccessData, MODES, type Mode } from './types';
import { Result, useAction } from './use-action';

export function Access({ data }: { data: AccessData }) {
  return (
    <>
      {!data.featureOn && <Notice tone="warn">Tính năng “Mở cơ sở dữ liệu qua proxy” đang tắt: bạn đọc chưa mở được. Quản trị trường bật ở mục Tính năng.</Notice>}
      <p className="muted">Bạn đọc đã đăng nhập mở cơ sở dữ liệu qua UniLib; UniLib chỉ chuyển tới địa chỉ đã lưu, và chỉ khi tên miền đã khai dưới đây. Máy chủ UniLib không gọi tới proxy hay nhà cung cấp.</p>
      <ConfigForm config={data.config} />
      {data.resources.length === 0 && <p className="empty">Chưa có cơ sở dữ liệu nào.</p>}
      {data.resources.map((resource) => <ResourceForm key={resource.id} resource={resource} prefix={data.config?.loginPrefix ?? null} />)}
    </>
  );
}

function ConfigForm({ config }: { config: AccessData['config'] }) {
  const { busy, problem, errors, done, run } = useAction();
  const [prefix, setPrefix] = useState(config?.loginPrefix ?? '');
  const [enabled, setEnabled] = useState(config?.enabled ?? false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await run('PUT', 'access/config', { loginPrefix: prefix, enabled }, 'Đã lưu cấu hình proxy.');
  };
  return (
    <section className="panel" aria-labelledby="px">
      <h2 id="px">Proxy của trường</h2>
      <form onSubmit={submit} noValidate>
        <Field id="px-prefix" label="Tiền tố đăng nhập (ví dụ https://ezproxy.truong.edu.vn/login)" hint="Phải bắt đầu bằng https://, không có ?, # hay user:pass@. UniLib thêm ?url=<địa chỉ đích>." error={errors.loginPrefix}>
          {(aria) => <input {...aria} value={prefix} onChange={(e) => setPrefix(e.target.value)} autoComplete="off" inputMode="url" />}
        </Field>
        <label><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Bật proxy</label>
        <Result done={done} problem={problem} />
        <button type="submit" className="main" disabled={busy}>Lưu cấu hình</button>
      </form>
    </section>
  );
}

function ResourceForm({ resource, prefix }: { resource: AccessData['resources'][number]; prefix: string | null }) {
  const { busy, problem, errors, done, run } = useAction();
  const [mode, setMode] = useState<Mode>(resource.mode);
  const [domains, setDomains] = useState(resource.domains.join('\n'));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await run('PUT', `access/${resource.id}`, { mode, domains: domains.split(/\s*[\n,]+\s*/).filter(Boolean) }, 'Đã lưu.');
  };
  // Chỉ để thử bằng mắt: dựng ở trình duyệt, mở thẻ mới; không gọi từ máy chủ.
  const sample = resource.url ? (mode === 'proxy' && prefix ? `${prefix.replace(/[?#].*$/, '')}?url=${encodeURIComponent(resource.url)}` : resource.url) : null;
  return (
    <section className="panel" aria-labelledby={`ac-${resource.id}`}>
      <h3 id={`ac-${resource.id}`}>{resource.name}</h3>
      <p className="muted">{resource.url ?? 'Chưa có địa chỉ truy cập'} · {resource.opens30.toLocaleString('vi')} lượt mở trong 30 ngày (ẩn danh)</p>
      <form onSubmit={submit} noValidate>
        <div className="grid">
          <Field id={`ac-m-${resource.id}`} label="Cách mở" error={errors.mode}>
            {(aria) => (
              <select {...aria} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
                {Object.entries(MODES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            )}
          </Field>
          <Field id={`ac-d-${resource.id}`} label="Tên miền được phép (mỗi dòng một tên)" hint="Chỉ ghi tên miền, ví dụ sciencedirect.com; tên miền con cũng được chấp nhận." error={errors.domains}>
            {(aria) => <textarea {...aria} rows={3} value={domains} onChange={(e) => setDomains(e.target.value)} />}
          </Field>
        </div>
        <Result done={done} problem={problem} />
        <button type="submit" className="main" disabled={busy}>Lưu</button>
        {sample && <> <a href={sample} target="_blank" rel="noreferrer noopener">Thử: mở liên kết ở thẻ mới</a></>}
      </form>
    </section>
  );
}
