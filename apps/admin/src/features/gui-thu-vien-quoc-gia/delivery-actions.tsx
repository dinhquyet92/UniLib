'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { Field } from '../../components/field';
import { explain } from '../../lib/send';
import styles from '../bao-cao-thu-vien/bao-cao-thu-vien.module.css';
import { Message } from '../bao-cao-thu-vien/message';
import { BRIDGE } from '../bao-cao-thu-vien/types';
import { useSave } from '../bao-cao-thu-vien/use-save';
import type { Delivery } from './types';

/** Tải gói qua fetch, không phải liên kết: API có thể từ chối (409) kèm lý do mà người dùng cần đọc. */
async function fetchPackage(id: string): Promise<string | null> {
  try {
    const reply = await fetch(`/api/${BRIDGE}/deliveries/${id}/package`);
    if (!reply.ok) return explain({ ...(await reply.json().catch(() => ({}))), status: reply.status });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await reply.blob());
    link.download = /filename="([^"]+)"/.exec(reply.headers.get('content-disposition') ?? '')?.[1] ?? 'goi.zip';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    return null;
  } catch {
    return explain({ status: 0 });
  }
}

/** Các bước của một đợt: chép toàn văn (nếu chọn), tải gói, ghi nhận đã gửi, ghi biên nhận. */
export function DeliveryActions({ delivery, workerDirReady }: { delivery: Delivery; workerDirReady: boolean }) {
  const router = useRouter();
  const { id, state, version, needsBuild, packageSha256 } = delivery;
  const { busy, fields, error, done, save } = useSave();
  const [loading, setLoading] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    if (state !== 'building') return;
    const timer = setInterval(() => router.refresh(), 5_000);
    return () => clearInterval(timer);
  }, [state, router]);
  const download = async () => {
    setLoading(true);
    setRefused(await fetchPackage(id));
    setLoading(false);
    router.refresh();
  };
  const confirm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void save('POST', `deliveries/${id}/confirm`, { version, receiptNo: form.get('receiptNo'), confirmedOn: form.get('confirmedOn') }, 'Đã ghi biên nhận.');
  };
  const editable = state === 'ready' || state === 'failed';
  return (
    <section className={styles.box} aria-labelledby="cac-buoc">
      <h2 id="cac-buoc">Các bước</h2>
      <p className={styles.sub}>Hệ thống không tự gửi gì ra ngoài. Bạn tải gói, tự gửi, rồi ghi nhận ở đây.</p>
      <div className="row-buttons">
        {editable && needsBuild && <button type="button" className="main" disabled={busy || !workerDirReady} onClick={() => void save('POST', `deliveries/${id}/build`, { version }, 'Đã giao việc chép toàn văn.')}>Chép toàn văn đã chọn</button>}
        <button type="button" className={needsBuild ? undefined : 'main'} disabled={loading || needsBuild || state === 'building'} onClick={() => void download()}>Tải gói ZIP</button>
        {state === 'ready' && packageSha256 && !needsBuild && (
          <button type="button" disabled={busy} onClick={() => {
            if (window.confirm('Bạn đã gửi gói vừa tải cho Thư viện Quốc gia? Sau khi ghi nhận thì không đổi đợt này được nữa.')) void save('POST', `deliveries/${id}/sent`, { version }, 'Đã ghi nhận đã gửi.');
          }}>Ghi nhận đã gửi</button>
        )}
      </div>
      {editable && needsBuild && !workerDirReady && <p className="bad">Máy chủ chưa đặt thư mục xuất (BULK_DIR) nên chưa chép toàn văn được. Hãy báo người quản trị máy chủ.</p>}
      {state === 'sent' && (
        <form onSubmit={confirm} noValidate className={styles.narrow} aria-label="Ghi biên nhận">
          <Field id="bien-nhan" label="Số biên nhận" error={fields.receiptNo}>{(aria) => <input {...aria} name="receiptNo" maxLength={200} />}</Field>
          <Field id="ngay-bien-nhan" label="Ngày trên biên nhận" error={fields.confirmedOn}>{(aria) => <input {...aria} type="date" name="confirmedOn" />}</Field>
          <button type="submit" className="main" disabled={busy}>Ghi biên nhận</button>
        </form>
      )}
      <Message error={refused ?? error} done={done} />
    </section>
  );
}
