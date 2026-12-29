'use client';
import { Result, useAction } from './use-action';

/** Huỷ đăng ký: các số dự kiến chưa tới bị bỏ, số đã nhận giữ nguyên. */
export function CancelButton({ id, title }: { id: string; title: string }) {
  const { busy, problem, done, run } = useAction();
  return (
    <div>
      <button type="button" disabled={busy} onClick={() => { if (window.confirm(`Huỷ đăng ký “${title}”? Các số dự kiến chưa tới sẽ bị bỏ, số đã nhận giữ nguyên.`)) void run('POST', `subscriptions/${id}/cancel`, {}, 'Đã huỷ đăng ký.'); }}>
        Huỷ đăng ký
      </button>
      <Result problem={problem} done={done} />
    </div>
  );
}
