'use client';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';

const REFUSED: Record<string, string> = {
  copy_ended: 'Bản sao này đã hết hạn, hết lượt tải hoặc đã bị thu hồi.',
  not_allowed: 'Quyền của tài liệu đã đổi nên hiện không tải bản sao được.',
  login: 'Phiên đăng nhập đã hết. Hãy đăng nhập lại rồi thử lần nữa.',
};
const FAILED = 'Chưa tải được, hãy thử lại sau ít phút.';

/**
 * Nút tải bản sao đã duyệt. Vé chỉ dùng được một lần và chỉ ở trình duyệt này: cổng phát tệp đặt cookie trước,
 * rồi băm của cookie đi kèm lúc xin vé (docs/dac-ta/repo-chuan-yeu-cau-ban-sao.md).
 */
export function DownloadCopy({ id, mediaUrl, label }: { id: string; mediaUrl: string; label: string }) {
  const router = useRouter();
  const frame = `ban-sao-${useId()}`;
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);
  const sent = useRef(false);

  const download = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setSaid(null);
    try {
      const prepared = await fetch(`${mediaUrl}/v1/copy/prepare`, { method: 'POST', credentials: 'include' });
      if (!prepared.ok) throw new Error('prepare');
      const { device } = (await prepared.json()) as { device: string };
      const reply = await fetch(`/api/yeu-cau-ban-sao/${id}/tai`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ device }) });
      const issued = (await reply.json()) as { ticket?: string; mediaUrl?: string; code?: string };
      if (!reply.ok || !issued.ticket || !issued.mediaUrl) {
        setSaid({ bad: true, text: REFUSED[issued.code ?? ''] ?? FAILED });
        return;
      }
      form.action = `${issued.mediaUrl}/v1/copy/download`;
      (form.elements.namedItem('ticket') as HTMLInputElement).value = issued.ticket;
      sent.current = true;
      form.submit();
      setSaid({ bad: false, text: 'Đang tải tệp về máy.' });
      setTimeout(() => router.refresh(), 2500); // số lần còn lại
    } catch {
      setSaid({ bad: true, text: FAILED });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form method="post" target={frame} onSubmit={download} className="copy-download">
      <input type="hidden" name="ticket" />
      <button type="submit" className="button primary" disabled={busy} aria-label={`Tải bản sao: ${label}`}>Tải bản sao</button>
      <p className={said?.bad ? 'bad' : 'muted'} role="status">{said?.text}</p>
      {/* Tải thành công thì khung không nạp trang nào; khung có nạp nghĩa là cổng phát tệp đã từ chối. */}
      <iframe
        name={frame} title="Tải bản sao" hidden
        onLoad={() => {
          if (!sent.current) return;
          sent.current = false;
          setSaid({ bad: true, text: FAILED });
        }}
      />
    </form>
  );
}
