'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { explain, type Problem, sendTo } from '../../lib/send';

/** Gọi API ERM qua cầu nối /api/erm; giữ trạng thái bận, lỗi từng ô và lời báo xong. */
export function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState('');
  const run = async <T,>(method: 'POST' | 'PUT' | 'DELETE', path: string, body: object | Blob | undefined, message: string | ((data: T) => string)) => {
    setBusy(true);
    setDone('');
    const reply = await sendTo<T>('erm', method, path, body);
    setBusy(false);
    const failed: Problem | null = reply.ok ? null : reply.problem;
    setErrors(failed?.fields ?? {});
    setProblem(failed && !failed.fields ? explain(failed) : '');
    if (!reply.ok) return null;
    setDone(typeof message === 'string' ? message : message(reply.data));
    router.refresh();
    return reply.data;
  };
  return { busy, problem, errors, done, run };
}

export function Result({ done, problem }: { done: string; problem: string }) {
  return (
    <>
      <p role="status" className="good">{done}</p>
      {problem && <p className="bad" role="alert">{problem}</p>}
    </>
  );
}
