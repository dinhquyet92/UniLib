# @unilib/sdk

Kiểu và client mỏng cho API công khai của UniLib (docs/dac-ta/api-cong-khai.md, mục 3.3). Chưa đăng lên npm.

- `openapi.json`: bản spec đã commit. Bài thử `apps/api/test/openapi.test.ts` so nó với spec thật; đổi API thì chạy
  `UPDATE_SPEC=1 pnpm --filter @unilib/api test openapi`.
- `src/schema.ts`: kiểu sinh từ spec, `pnpm --filter @unilib/sdk gen`. Đừng sửa tay.
- TypeScript của gói này là 5.x vì `openapi-typescript` chưa hỗ trợ 7; phần còn lại của kho dùng 7.
