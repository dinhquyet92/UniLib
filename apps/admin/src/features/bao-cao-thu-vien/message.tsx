/** Kết quả của lần lưu vừa rồi, đọc được bằng trình đọc màn hình. */
export function Message({ error, done }: { error: string | null; done: string | null }) {
  if (error) return <p className="bad" role="alert">{error}</p>;
  return done ? <p className="good" role="status">{done}</p> : null;
}
