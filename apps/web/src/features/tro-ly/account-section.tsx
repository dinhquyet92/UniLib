import { myAssistant } from './state';

export const order = 150;

/** Chỉ hiện khi trường đã bật trợ lý AI. Không gọi được API thì bỏ qua, trang tài khoản vẫn phải mở được. */
export default async function AssistantLink() {
  try {
    if (!(await myAssistant()).enabled) return null;
  } catch (error) {
    console.error('Không hỏi được trợ lý AI:', (error as Error).message);
    return null;
  }
  return <p><a href="/tro-ly">Trợ lý AI</a>: hỏi trên học liệu của môn, tìm tài liệu bằng câu hỏi.</p>;
}
