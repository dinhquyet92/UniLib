'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { explain, type Problem, sendTo } from '../../lib/send';
import { BRIDGE } from './types';

/** Gửi một thay đổi rồi nạp lại trang. Người khác vừa sửa (409) thì cũng nạp lại để thấy bản mới, và giữ lời báo. */
export function useSave() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const save = async <T,>(method: 'POST' | 'PUT', path: string, body: object, message: string | null = null): Promise<T | null> => {
    setBusy(true);
    setProblem(null);
    setDone(null);
    const reply = await sendTo<T>(BRIDGE, method, path, body);
    setBusy(false);
    if (!reply.ok) {
      setProblem(reply.problem);
      if (reply.problem.status === 409) router.refresh();
      return null;
    }
    setDone(message);
    router.refresh();
    return reply.data;
  };
  const fields = problem?.fields ?? {};
  /** Lời báo chung, khi lỗi không thuộc ô nào. */
  const error = problem && !problem.fields ? explain(problem) : null;
  return { busy, fields, error, done, save, clear: () => { setProblem(null); setDone(null); } };
}
