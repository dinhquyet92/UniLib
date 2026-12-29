'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { explain, type Problem, sendTo } from '../../lib/send';

export type Errors = Record<string, string>;
type Method = 'POST' | 'PUT';

/** Lời báo cho lỗi thường gặp ở màn hình này; còn lại dùng lời chung. */
function say(problem: Problem): string {
  if (problem.code === 'wrong_status') return 'Số này đã được xử lý, tải lại.';
  if (problem.code === 'feature_off') return 'Tính năng chưa bật.';
  return explain(problem);
}

/**
 * Gọi API tạp chí rồi tải lại dữ liệu trang. Lỗi theo ô trả về `errors` cho biểu mẫu; lỗi khác hiện một câu ở `problem`.
 * Số đã được người khác xử lý (`wrong_status`) thì tự tải lại bảng.
 */
export function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [done, setDone] = useState('');
  const run = async <T,>(method: Method, path: string, body: object, message: string, after?: (data: T) => void): Promise<boolean> => {
    setBusy(true);
    setDone('');
    const reply = await sendTo<T>('tap-chi', method, path, body);
    setBusy(false);
    const failed: Problem | null = reply.ok ? null : reply.problem;
    setErrors(failed?.fields ?? {});
    setProblem(failed && !failed.fields ? say(failed) : '');
    if (failed) {
      if (failed.code === 'wrong_status') router.refresh();
      return false;
    }
    setDone(message);
    after?.(reply.ok ? reply.data : (undefined as T));
    router.refresh();
    return true;
  };
  return { busy, problem, errors, done, run, setProblem, setDone };
}

export function Result({ problem, done }: { problem: string; done: string }) {
  return (
    <>
      {problem && <p className="bad" role="alert">{problem}</p>}
      <p role="status" className="good">{done}</p>
    </>
  );
}
