import { proxyTo } from '../../../../lib/proxy';

type Context = { params: Promise<{ path?: string[] }> };

/** Sửa metadata hàng loạt: trình duyệt hỏi tiến độ (GET) và gửi các bước (POST, kể cả tạo lượt ở gốc). Chỉ biên mục viên toàn trường dùng được. */
const [one, root] = [proxyTo('/v1/preservation/bulk-edits/'), proxyTo('/v1/preservation/bulk-edits')];
const handle = async (request: Request, { params }: Context) => {
  const { path = [] } = await params;
  return (path.length ? one : root)(request, { params: Promise.resolve({ path }) });
};
export { handle as GET, handle as POST };
