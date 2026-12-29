'use client';
import { Notice } from '@unilib/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { explain, type Problem, sendTo } from '../../lib/send';

/** Gọi API rồi tải lại dữ liệu; lỗi theo ô trả về cho biểu mẫu, lỗi khác hiện một câu. Trả về null nếu hỏng. */
export function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [done, setDone] = useState('');
  const run = async <T extends object>(method: 'POST' | 'PUT', path: string, body: object, message: string): Promise<T | null> => {
    setBusy(true);
    setDone('');
    const reply = await sendTo<T>('nha-cung-cap', method, path, body);
    setBusy(false);
    setProblem(reply.ok ? null : reply.problem);
    if (reply.ok) setDone(message);
    if (reply.ok || reply.problem.code === 'wrong_status') router.refresh(); // người khác vừa xử lý: hiện trạng thái mới
    return reply.ok ? reply.data : null;
  };
  return { busy, problem, errors: problem?.fields ?? {}, done, run };
}

/** `shown`: các ô biểu mẫu tự hiện lỗi; lỗi của ô khác thì hiện ở đây, không để mất. */
export function Result({ problem, done, shown = [] }: { problem: Problem | null; done: string; shown?: readonly string[] }) {
  const hidden = Object.entries(problem?.fields ?? {}).filter(([field]) => !shown.includes(field)).map(([, message]) => message);
  const text = problem && (problem.fields ? hidden.join('. ') : explain(problem));
  return (
    <>
      {text && <Notice tone="bad">{text}</Notice>}
      <p role="status" className="good">{done}</p>
    </>
  );
}
