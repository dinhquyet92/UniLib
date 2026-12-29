-- Lượt dùng theo COUNTER (docs/dac-ta/bao-quan-thong-ke.md, mục 3.3). API (unilib_app) chỉ ghi thêm; worker đọc, gom, xoá.
INSERT INTO analytics.usage_key (day, key) VALUES ('2026-01-05', sha256('khoa'));
SELECT pg_temp.must_be('Khoá băm theo ngày: API đọc được để băm', (SELECT count(*) FROM analytics.usage_key WHERE day = '2026-01-05') = 1);
SELECT pg_temp.must_fail('Khoá băm phải đủ 32 byte',
  $q$ INSERT INTO analytics.usage_key (day, key) VALUES ('2026-01-06', 'ngan') $q$, '23514');
UPDATE analytics.usage_key SET key = sha256('khac') WHERE day = '2026-01-05';
DELETE FROM analytics.usage_key WHERE day = '2026-01-05';
SELECT pg_temp.must_be('Khoá băm: API không sửa, không xoá được',
  (SELECT key = sha256('khoa') FROM analytics.usage_key WHERE day = '2026-01-05'));

INSERT INTO analytics.usage_event (id, at, instance_id, kind, subject_hash, bot) VALUES
  ('81000000-0000-0000-0000-000000000001', '2026-01-05T05:00Z', '81000000-0000-0000-0000-0000000000b1', 'request', substr(sha256('ai'), 1, 16), false);
SELECT pg_temp.must_be('Lượt dùng thô: API ghi được nhưng không đọc lại được', NOT EXISTS (SELECT FROM analytics.usage_event));
SELECT pg_temp.must_fail('Lượt dùng thiếu subject_hash bị từ chối', $q$
  INSERT INTO analytics.usage_event (at, instance_id, kind, bot) VALUES (now(), '81000000-0000-0000-0000-0000000000b1', 'request', false) $q$, '23502');
SELECT pg_temp.must_fail('subject_hash phải đúng 16 byte, không lưu nguyên văn được', $q$
  INSERT INTO analytics.usage_event (at, instance_id, kind, subject_hash, bot)
  VALUES (now(), '81000000-0000-0000-0000-0000000000b1', 'request', '203.0.113.9', false) $q$, '23514');
SELECT pg_temp.must_fail('Loại lượt dùng lạ bị từ chối', $q$
  INSERT INTO analytics.usage_event (at, instance_id, kind, subject_hash, bot)
  VALUES (now(), '81000000-0000-0000-0000-0000000000b1', 'view', substr(sha256('ai'), 1, 16), false) $q$, '23514');
SELECT pg_temp.must_fail('API không ghi được số đã gom', $q$
  INSERT INTO analytics.item_usage_daily VALUES (tenancy.current_tenant(), '2026-01-05', '81000000-0000-0000-0000-0000000000b1', 1, 1, 1, 1) $q$, '42501');
SELECT pg_temp.must_fail('API không đổi được ngày bắt đầu đếm', $q$
  INSERT INTO analytics.setting_counter (counter_since, rolled_at) VALUES ('2020-01-01', now()) $q$, '42501');
INSERT INTO analytics.usage_excluded_daily (day, dropped) VALUES ('2026-01-05', 3);
SELECT pg_temp.must_be('Không bảng lượt dùng nào có cột chứa IP, user-agent hay mã người', NOT EXISTS (
  SELECT FROM information_schema.columns WHERE table_schema = 'analytics' AND table_name IN ('usage_event', 'usage_key', 'item_usage_daily', 'usage_excluded_daily')
     AND (column_name ~ '(^|_)(ip|ua|agent|person|user)(_|$)' OR data_type = 'inet')));

RESET ROLE;
SET LOCAL ROLE unilib_worker;
SELECT pg_temp.must_be('Lượt dùng thô: worker đọc được', (SELECT count(*) FROM analytics.usage_event) = 1);
UPDATE analytics.usage_event SET bot = true;
SELECT pg_temp.must_be('Lượt dùng thô: worker cũng không sửa được', (SELECT NOT bot FROM analytics.usage_event));
INSERT INTO analytics.item_usage_daily VALUES (tenancy.current_tenant(), '2026-01-05', '81000000-0000-0000-0000-0000000000b1', 3, 2, 1, 1);
SELECT pg_temp.must_fail('Số duy nhất không vượt tổng', $q$
  UPDATE analytics.item_usage_daily SET unique_investigations = 4 WHERE instance_id = '81000000-0000-0000-0000-0000000000b1' $q$, '23514');
SELECT pg_temp.must_fail('Mỗi request phải có investigation đi kèm', $q$
  UPDATE analytics.item_usage_daily SET total_requests = 4 WHERE instance_id = '81000000-0000-0000-0000-0000000000b1' $q$, '23514');
INSERT INTO analytics.setting_counter (counter_since, rolled_at) VALUES ('2026-01-05', now());
DELETE FROM analytics.usage_event WHERE id = '81000000-0000-0000-0000-000000000001';
DELETE FROM analytics.usage_key WHERE day = '2026-01-05';
SELECT pg_temp.must_be('Worker xoá được lượt dùng thô và khoá cũ',
  NOT EXISTS (SELECT FROM analytics.usage_event) AND NOT EXISTS (SELECT FROM analytics.usage_key));

SET LOCAL app.tenant_id = '0000000b-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('Worker ở trường 2 không thấy số của trường 1',
  NOT EXISTS (SELECT FROM analytics.item_usage_daily) AND NOT EXISTS (SELECT FROM analytics.setting_counter));
RESET ROLE;
SET LOCAL ROLE unilib_app;
SET LOCAL app.tenant_id = '0000000a-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('API đọc được số đã gom', (SELECT total_requests FROM analytics.item_usage_daily WHERE day = '2026-01-05') = 1);
INSERT INTO analytics.usage_event (id, at, instance_id, kind, subject_hash, bot) VALUES
  ('81000000-0000-0000-0000-000000000002', '2026-01-05T06:00Z', '81000000-0000-0000-0000-0000000000b1', 'investigation', substr(sha256('ai'), 1, 16), true);

INSERT INTO analytics.sushi_client (name, customer_id, requestor_id, api_key_hash, key_last4) VALUES ('Bên thu thập', 'kho-1', 'ben-1', sha256('khoa'), 'abcd');
SELECT pg_temp.must_fail('Khoá SUSHI phải là băm 32 byte, không lưu nguyên văn được', $q$
  INSERT INTO analytics.sushi_client (name, customer_id, requestor_id, api_key_hash, key_last4) VALUES ('x', 'kho-2', 'ben-1', 'khoa-nguyen-van', 'abcd') $q$, '23514');
SELECT pg_temp.must_fail('Hai bên thu thập không trùng customer_id', $q$
  INSERT INTO analytics.sushi_client (name, customer_id, requestor_id, api_key_hash, key_last4) VALUES ('x', 'kho-1', 'ben-2', sha256('k2'), 'abcd') $q$, '23505');
