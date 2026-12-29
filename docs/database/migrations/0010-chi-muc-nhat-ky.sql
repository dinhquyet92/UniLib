-- Chỉ mục cho màn hình nhật ký thao tác (docs/dac-ta/api-cong-khai.md, mục 3.9). Tạo trên bảng cha thì phân vùng hiện có cũng được tạo theo.
-- Khoá ghi bảng trong lúc tạo và không dùng được CONCURRENTLY trên bảng phân vùng: chạy ngoài giờ.

CREATE INDEX ON platform.audit_log (tenant_id, action, at DESC);
CREATE INDEX ON platform.audit_log (tenant_id, actor_id, at DESC);
