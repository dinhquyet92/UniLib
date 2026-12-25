-- Thống kê và báo cáo kiểm định (docs/dac-ta/analytics.md)
INSERT INTO analytics.reading_daily (day, digital_object_id, instance_id, requests, unique_requests) VALUES
  ('2026-01-05', '80000000-0000-0000-0000-0000000000d1', '80000000-0000-0000-0000-0000000000b1', 3, 2);
SELECT pg_temp.must_fail('Một ngày, một tệp chỉ một dòng lượt đọc', $q$
  INSERT INTO analytics.reading_daily (day, digital_object_id, instance_id, requests, unique_requests) VALUES
  ('2026-01-05', '80000000-0000-0000-0000-0000000000d1', '80000000-0000-0000-0000-0000000000b1', 1, 1) $q$, '23505');
INSERT INTO analytics.usage_daily (day, name, count) VALUES ('2026-01-05', 'assistant.question', 1);
SELECT pg_temp.must_fail('Tên số liệu không nhận chữ tự do, để không lọt nội dung câu hỏi', $q$
  INSERT INTO analytics.usage_daily (day, name, count) VALUES ('2026-01-05', 'Ai hỏi gì', 1) $q$, '23514');
INSERT INTO analytics.setting (textbook_per_1000, required_per_1000, coverage_percent, unused_months) VALUES (50, 20, 100, 12);
SELECT pg_temp.must_fail('Tỷ lệ đạt không quá 100%',
  $q$ UPDATE analytics.setting SET coverage_percent = 101 $q$, '23514');
