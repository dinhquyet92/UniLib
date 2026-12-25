-- Nhật ký kiểm toán chỉ thêm
INSERT INTO platform.audit_log (actor_kind, action, resource) VALUES ('system', 'test', 'x');
SELECT pg_temp.must_fail('Nhật ký kiểm toán không sửa được',
  'UPDATE platform.audit_log SET action = ''y''', 'P0001');

-- Nhận diện của trường
CREATE FUNCTION pg_temp.new_brand(v int, p text, a text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO platform.brand (version, school_name, library_name, primary_color, accent_color)
  VALUES (v, '{"vi":"Trường"}', '{"vi":"Thư viện"}', p, a) $$;
CREATE FUNCTION pg_temp.publish(v int) RETURNS void LANGUAGE sql AS $$
  UPDATE platform.brand SET status = 'archived' WHERE status = 'published';
  UPDATE platform.brand SET status = 'published', published_at = now() WHERE version = v $$;
SELECT pg_temp.must_be('Hàm tương phản đúng với hai mốc chuẩn (21 và 4,54)',
  round(platform.contrast('#000000', '#ffffff')::numeric, 2) = 21.00 AND
  round(platform.contrast('#767676', '#ffffff')::numeric, 2) = 4.54);
DO $$ BEGIN
  PERFORM pg_temp.new_brand(1, '#6b1426', '#e8c987'); PERFORM pg_temp.publish(1);
  PERFORM pg_temp.new_brand(2, '#f5d76e', '#e8c987');
END $$;
SELECT pg_temp.must_fail('Màu chính quá nhạt không công bố được', 'SELECT pg_temp.publish(2)', '23514');
SELECT pg_temp.must_be('Công bố hỏng thì bản cũ vẫn dùng',
  (SELECT version FROM platform.brand WHERE status = 'published') = 1);
SELECT pg_temp.must_fail('Mỗi trường một bản nháp',
  $q$ SELECT pg_temp.new_brand(3, '#123a63', '#e8c987') $q$, '23505');
DO $$ BEGIN
  UPDATE platform.brand SET primary_color = '#123a63' WHERE version = 2; PERFORM pg_temp.publish(2);
END $$;
SELECT pg_temp.must_fail('Mỗi trường một bản đang dùng',
  $q$ UPDATE platform.brand SET status = 'published' WHERE version = 1 $q$, '23505');
SELECT pg_temp.must_fail('Bản đã công bố không sửa được',
  $q$ UPDATE platform.brand SET accent_color = '#ffffff' WHERE version = 2 $q$, 'P0001');
DO $$ BEGIN PERFORM pg_temp.publish(1); END $$;
SELECT pg_temp.must_be('Quay lại được bản cũ',
  (SELECT primary_color FROM platform.brand WHERE status = 'published') = '#6b1426');
SELECT pg_temp.must_fail('Mã màu lạ bị từ chối (chống chèn CSS)',
  $q$ SELECT pg_temp.new_brand(9, 'red;}body{', '#e8c987') $q$, '23514');

-- Sự kiện và cờ tính năng (docs/dac-ta/events.md)
INSERT INTO platform.outbox (id, type, subject, data) VALUES
  ('15000000-0000-0000-0000-000000000001', 'vn.edu.unilib.loan.created.v1', 'loans/x', '{}');
SELECT pg_temp.must_fail('Loại sự kiện sai dạng bị từ chối, vì sẽ không consumer nào nhận',
  $q$ INSERT INTO platform.outbox (type, subject, data) VALUES ('loan.created', 'loans/x', '{}') $q$, '23514');
SELECT pg_temp.must_fail('Sự kiện không thể vừa giao xong vừa bị bỏ',
  $q$ UPDATE platform.outbox SET published_at = now(), failed_at = now() WHERE id = '15000000-0000-0000-0000-000000000001' $q$, '23514');
INSERT INTO platform.inbox (event_id, consumer) VALUES
  ('15000000-0000-0000-0000-000000000001', 'mot'), ('15000000-0000-0000-0000-000000000001', 'hai');
SELECT pg_temp.must_fail('Một consumer không ghi nhận hai lần cùng một sự kiện',
  $q$ INSERT INTO platform.inbox (event_id, consumer) VALUES ('15000000-0000-0000-0000-000000000001', 'mot') $q$, '23505');
INSERT INTO platform.feature (key, enabled) VALUES ('thu_nghiem', true);
SELECT pg_temp.must_fail('Khoá cờ tính năng sai dạng bị từ chối',
  $q$ INSERT INTO platform.feature (key, enabled) VALUES ('Thử nghiệm', true) $q$, '23514');
INSERT INTO platform.webhook_endpoint (id, name, url, types) VALUES
  ('15000000-0000-0000-0000-0000000000e1', 'LMS', 'https://lms.example/nhan', '{vn.edu.unilib.loan.created.v1}');
INSERT INTO platform.webhook_delivery (event_id, endpoint_id) VALUES
  ('15000000-0000-0000-0000-000000000001', '15000000-0000-0000-0000-0000000000e1');
SELECT pg_temp.must_fail('Một sự kiện chỉ xếp hàng một lần cho mỗi nơi nhận webhook',
  $q$ INSERT INTO platform.webhook_delivery (event_id, endpoint_id) VALUES ('15000000-0000-0000-0000-000000000001', '15000000-0000-0000-0000-0000000000e1') $q$, '23505');
SELECT pg_temp.must_fail('Nơi nhận webhook phải chọn ít nhất một loại sự kiện',
  $q$ INSERT INTO platform.webhook_endpoint (name, url, types) VALUES ('Trống', 'https://lms.example/nhan', '{}') $q$, '23514');
SET LOCAL app.tenant_id = '0000000b-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('Trường 2 không thấy sự kiện hay cờ của trường 1',
  NOT EXISTS (SELECT FROM platform.outbox) AND NOT EXISTS (SELECT FROM platform.inbox) AND NOT EXISTS (SELECT FROM platform.feature)
  AND NOT EXISTS (SELECT FROM platform.webhook_endpoint) AND NOT EXISTS (SELECT FROM platform.webhook_delivery));
INSERT INTO platform.feature (key, enabled) VALUES ('thu_nghiem', false);
SET LOCAL app.tenant_id = '0000000a-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('Hai trường đặt cờ độc lập', (SELECT enabled FROM platform.feature WHERE key = 'thu_nghiem'));
DELETE FROM platform.outbox WHERE id = '15000000-0000-0000-0000-000000000001';
SELECT pg_temp.must_be('Xoá sự kiện thì lượt gửi webhook của nó cũng mất', NOT EXISTS (SELECT FROM platform.webhook_delivery));

-- Phân vùng nhật ký theo tháng
RESET ROLE;
SELECT pg_temp.must_be('Nhật ký có chỗ ghi cho tháng này và 3 tháng tới', platform.audit_months_ahead() = 3);
-- Giả làm lúc sắp hết chỗ: gỡ hai tháng cuối.
CREATE FUNCTION pg_temp.audit_part(i int) RETURNS text LANGUAGE sql AS $$
  SELECT 'platform.audit_log_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => i), 'YYYYMM') $$;
CREATE FUNCTION pg_temp.drop_audit_parts() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE 'DROP TABLE ' || pg_temp.audit_part(2);
  EXECUTE 'DROP TABLE ' || pg_temp.audit_part(3);
END $$;
CREATE FUNCTION pg_temp.audit_bounds() RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('timezone', 'UTC', true);
  RETURN (SELECT string_agg(pg_get_expr(c.relpartbound, c.oid), ' ' ORDER BY c.relname) FROM pg_class c
           JOIN pg_inherits i ON i.inhrelid = c.oid WHERE i.inhparent = 'platform.audit_log'::regclass);
END $$;
CREATE TEMP TABLE bounds AS SELECT pg_temp.audit_bounds() AS before;
SELECT pg_temp.drop_audit_parts() \g /dev/null
SELECT pg_temp.must_be('Đếm đúng số tháng còn lại khi thiếu phân vùng', platform.audit_months_ahead() = 1);
SELECT pg_temp.must_fail('Hết phân vùng thì không ghi được nhật ký (nên worker phải tạo trước)', $q$
  INSERT INTO platform.audit_log (tenant_id, at, actor_kind, action, resource)
  VALUES ('0000000b-0000-0000-0000-000000000000', now() + interval '2 months', 'system', 'x', 'x') $q$, '23514');
SET LOCAL ROLE unilib_app;
SELECT pg_temp.must_fail('Tài khoản API không tạo được phân vùng', 'SELECT platform.ensure_audit_partitions()', '42501');
SET LOCAL ROLE unilib_worker;
SET LOCAL timezone = 'Pacific/Kiritimati';   -- UTC+14
SELECT platform.ensure_audit_partitions() \g /dev/null
RESET ROLE;
SELECT pg_temp.must_be('Worker tạo lại đủ, ranh giới tháng y như cũ dù kết nối dùng múi giờ khác',
  platform.audit_months_ahead() = 3 AND pg_temp.audit_bounds() = (SELECT before FROM bounds));
SELECT pg_temp.must_be('Phân vùng mới được bảo vệ RLS, chỉ thêm và có đủ chỉ mục như phân vùng cũ',
  NOT EXISTS (SELECT FROM tenancy.unprotected_table)
  AND (SELECT count(*) = 4 AND count(DISTINCT (triggers, indexes, fks, policies)) = 1 AND min(triggers) > 0 AND min(indexes) = 2
              AND min(fks) = 1 AND min(policies) = 2 FROM (
    SELECT (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = i.inhrelid AND t.tgname = 'audit_append_only') AS triggers,
           (SELECT count(*) FROM pg_index x WHERE x.indrelid = i.inhrelid) AS indexes,
           (SELECT count(*) FROM pg_constraint f WHERE f.conrelid = i.inhrelid AND f.contype = 'f') AS fks,
           (SELECT count(*) FROM pg_policy p WHERE p.polrelid = i.inhrelid) AS policies
      FROM pg_inherits i WHERE i.inhparent = 'platform.audit_log'::regclass) x));

-- Gỡ phân vùng quá 24 tháng. Giả làm hệ thống đã chạy lâu: thêm phân vùng của 26 và 24 tháng trước.
CREATE FUNCTION pg_temp.old_part(i int) RETURNS void LANGUAGE plpgsql AS $$
DECLARE m timestamp := date_trunc('month', now() AT TIME ZONE 'UTC') - make_interval(months => i);
BEGIN
  EXECUTE format('CREATE TABLE platform.%I (LIKE platform.audit_log INCLUDING ALL)', 'audit_log_' || to_char(m, 'YYYYMM'));
  EXECUTE format('ALTER TABLE platform.audit_log ATTACH PARTITION platform.%I FOR VALUES FROM (%L) TO (%L)',
                 'audit_log_' || to_char(m, 'YYYYMM'), to_char(m, 'YYYY-MM-DD "00:00+00"'),
                 to_char(m + interval '1 month', 'YYYY-MM-DD "00:00+00"'));
END $$;
SELECT pg_temp.old_part(26), pg_temp.old_part(25), pg_temp.old_part(24) \g /dev/null
SELECT tenancy.protect_all() \g /dev/null
INSERT INTO platform.audit_log (tenant_id, at, actor_kind, action, resource) VALUES
  ('0000000a-0000-0000-0000-000000000000', now() - interval '26 months', 'system', 'cu', 'x'),
  ('0000000a-0000-0000-0000-000000000000', date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '24 months', 'system', 'vua', 'x');
SET LOCAL ROLE unilib_app;
SELECT pg_temp.must_fail('Tài khoản API không gỡ được phân vùng nhật ký', 'SELECT platform.drop_expired_audit_partitions()', '42501');
SET LOCAL ROLE unilib_worker;
SET LOCAL timezone = 'Pacific/Kiritimati';
SELECT pg_temp.must_be('Worker gỡ đúng hai phân vùng quá 24 tháng, giữ tháng vừa tròn 24 tháng',
  platform.drop_expired_audit_partitions() = 2);
RESET ROLE;
RESET timezone;
SELECT pg_temp.must_be('Còn tháng vừa tròn 24 tháng và dòng của nó; dòng 26 tháng trước đã đi cùng phân vùng',
  to_regclass('platform.audit_log_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '24 months', 'YYYYMM')) IS NOT NULL
  AND to_regclass('platform.audit_log_' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '25 months', 'YYYYMM')) IS NULL
  AND (SELECT array_agg(action) FROM platform.audit_log WHERE action IN ('cu','vua')) = ARRAY['vua']);
SET LOCAL ROLE unilib_worker;
SELECT pg_temp.must_be('Gọi lại không gỡ thêm gì', platform.drop_expired_audit_partitions() = 0);
RESET ROLE;
