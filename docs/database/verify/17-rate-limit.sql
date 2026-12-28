-- Giới hạn tốc độ
INSERT INTO platform.rate_limit_setting (mode) VALUES ('observe');
SELECT pg_temp.must_fail('Chế độ lạ bị từ chối', $q$ UPDATE platform.rate_limit_setting SET mode = 'block' $q$, '23514');
INSERT INTO platform.rate_limit_rule (id, kind, network, per_second, burst) VALUES
  ('17000000-0000-0000-0000-000000000001', 'lms', '10.1.0.0/24', 50, 300);
SELECT pg_temp.must_fail('Burst không được thấp hơn tốc độ', $q$
  INSERT INTO platform.rate_limit_rule (kind, network, per_second, burst) VALUES ('campus', '10.2.0.0/24', 50, 10) $q$, '23514');
SELECT pg_temp.must_fail('Dải IP phải có ở loại campus và lms', $q$
  INSERT INTO platform.rate_limit_rule (kind, per_second, burst) VALUES ('lms', 50, 300) $q$, '23514');
SELECT pg_temp.must_fail('Loại ip không có dải', $q$
  INSERT INTO platform.rate_limit_rule (kind, network, per_second, burst) VALUES ('ip', '10.3.0.0/24', 50, 300) $q$, '23514');
SELECT pg_temp.must_fail('Loại client phải có client id', $q$
  INSERT INTO platform.rate_limit_rule (kind, per_second, burst) VALUES ('client', 5, 10) $q$, '23514');
SELECT pg_temp.must_fail('Một dải chỉ khai một lần cho mỗi loại', $q$
  INSERT INTO platform.rate_limit_rule (kind, network, per_second, burst) VALUES ('lms', '10.1.0.0/24', 5, 10) $q$, '23505');
INSERT INTO platform.rate_limit_rule (kind, per_second, burst) VALUES ('ip', 40, 400);
SELECT pg_temp.must_fail('Mỗi trường một hạn mức ip mặc định', $q$
  INSERT INTO platform.rate_limit_rule (kind, per_second, burst) VALUES ('ip', 10, 20) $q$, '23505');
INSERT INTO platform.rate_limit_rule (kind, client_id, per_second, burst) VALUES ('client', 'may-1', 5, 10);
SELECT pg_temp.must_fail('Mỗi client chỉ một dòng', $q$
  INSERT INTO platform.rate_limit_rule (kind, client_id, per_second, burst) VALUES ('client', 'may-1', 6, 10) $q$, '23505');
SET LOCAL app.tenant_id = '0000000b-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('Trường khác không thấy quy tắc của trường 1',
  NOT EXISTS (SELECT FROM platform.rate_limit_rule) AND NOT EXISTS (SELECT FROM platform.rate_limit_setting));
INSERT INTO platform.rate_limit_rule (kind, client_id, per_second, burst) VALUES ('client', 'may-1', 7, 10);
SELECT pg_temp.must_be('Trường 2 khai cùng client id được', (SELECT count(*) FROM platform.rate_limit_rule) = 1);
