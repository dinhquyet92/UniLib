'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { explain, type Problem, sendTo } from '../../lib/send';

/** Gửi một thao tác liên thư viện: lỗi theo ô trả về cho biểu mẫu, lỗi khác thành một câu. */
export function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const run = async <T,>(method: 'POST' | 'PUT', path: string, body: object = {}): Promise<T | null> => {
    setBusy(true);
    setProblem(null);
    const reply = await sendTo<T>('lien-thu-vien', method, path, body);
    setBusy(false);
    if (!reply.ok) {
      setProblem(reply.problem);
      return null;
    }
    router.refresh();
    return reply.data;
  };
  const errors = problem?.fields ?? {};
  /** Câu báo khi lỗi không thuộc ô nào đang hiện. */
  const message = (shown: readonly string[]) => (problem && !shown.some((name) => name in errors) ? explain(problem) : '');
  return { busy, errors, message, clear: () => setProblem(null), run };
}

export const valuesOf = (form: HTMLFormElement) => Object.fromEntries([...new FormData(form)].map(([name, value]) => [name, String(value)]));
/** Khoá idempotency. getRandomValues chạy cả khi chạy thử qua http, randomUUID thì không. */
export const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
