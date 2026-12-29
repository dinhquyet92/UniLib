-- Hàng đợi chỉ mục tìm kiếm
CREATE FUNCTION pg_temp.queued(change text) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE before uuid; after uuid; changed timestamptz;
BEGIN
  UPDATE catalog.instance SET updated_at = '2020-01-01' WHERE id = '00000000-0000-0000-0000-0000000000b1';
  SELECT token INTO before FROM discovery.index_queue WHERE instance_id = '00000000-0000-0000-0000-0000000000b1';
  EXECUTE change;
  SELECT token INTO after FROM discovery.index_queue WHERE instance_id = '00000000-0000-0000-0000-0000000000b1';
  SELECT updated_at INTO changed FROM catalog.instance WHERE id = '00000000-0000-0000-0000-0000000000b1';
  -- Sửa chính biểu ghi thì ứng dụng tự ghi updated_at cùng số phiên bản.
  RETURN after IS NOT NULL AND after IS DISTINCT FROM before AND (changed = now() OR change ~ 'UPDATE catalog.instance ');
END $$;
SAVEPOINT tim_kiem;
DELETE FROM discovery.index_queue;
INSERT INTO catalog.authority (id, kind, label) VALUES ('00000000-0000-0000-0000-0000000000f1', 'person', 'Tác giả');
INSERT INTO catalog.collection (id, code, name) VALUES ('00000000-0000-0000-0000-000000000c02', 'thu', '{"vi":"Thử"}');
SELECT pg_temp.must_be('Mọi thay đổi ảnh hưởng tìm kiếm đều vào hàng đợi và đổi updated_at: ' || label, pg_temp.queued(change))
  FROM (VALUES
    ('biểu ghi', $q$ UPDATE catalog.instance SET title = 'Giải tích 2' $q$),
    ('tác giả', $q$ INSERT INTO catalog.contribution (instance_id, position, authority_id, display_name)
                    VALUES ('00000000-0000-0000-0000-0000000000b1', 1, '00000000-0000-0000-0000-0000000000f1', 'Tác giả') $q$),
    ('chủ đề', $q$ INSERT INTO catalog.instance_subject (instance_id, authority_id)
                   VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000f1') $q$),
    ('tên kiểm soát', $q$ UPDATE catalog.authority SET label = 'Tên khác' $q$),
    ('định danh', $q$ INSERT INTO catalog.identifier (instance_id, scheme, value)
                      VALUES ('00000000-0000-0000-0000-0000000000b1', 'isbn', '9780000000002') $q$),
    ('bộ sưu tập', $q$ INSERT INTO catalog.instance_collection (instance_id, collection_id)
                       VALUES ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000c02') $q$),
    ('tệp', $q$ INSERT INTO repository.file (digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status)
                VALUES ('00000000-0000-0000-0000-0000000000d1', 1, 'reading', 'k', 'application/pdf', 1, sha256('x'), 'clean') $q$),
    ('quyền đọc', $q$ UPDATE access.policy SET embargo_until = '2030-01-01' $q$),
    ('giấy phép', $q$ UPDATE access.licence SET valid = '[2020-01-01,2031-01-01)' $q$),
    ('tệp số', $q$ DELETE FROM repository.digital_object WHERE label = 'Chưa có quyền' $q$)
  ) v(label, change);
SELECT pg_temp.must_be('Kiểm toàn vẹn định kỳ không làm tài liệu thành "vừa sửa"',
  NOT pg_temp.queued($q$ UPDATE repository.file SET fixity_checked_at = now() $q$));
SELECT pg_temp.must_be('Kết quả kiểm toàn vẹn và lease của việc kiểm cũng không làm tài liệu thành "vừa sửa"',
  NOT pg_temp.queued($q$ UPDATE repository.file SET fixity_state = 'mismatch', fixity_lease_until = now() + interval '1 hour' $q$));
SELECT pg_temp.must_be('Khoảng đọc được là giao của giấy phép và ngày hết embargo, mượn số là loại hạn chế',
  (SELECT access = 'restricted' AND ready = '[2030-01-01,2031-01-01)' FROM access.online_object
    WHERE digital_object_id = '00000000-0000-0000-0000-0000000000d1'));
UPDATE access.policy SET level = 'open' WHERE digital_object_id = '00000000-0000-0000-0000-0000000000d1';
SELECT pg_temp.must_be('Tài liệu mở được nhận ra', 
  (SELECT access = 'open' FROM access.online_object WHERE digital_object_id = '00000000-0000-0000-0000-0000000000d1'));
UPDATE repository.file SET scan_status = 'infected' WHERE digital_object_id = '00000000-0000-0000-0000-0000000000d1';
SELECT pg_temp.must_be('Tệp chưa sạch virus thì không coi là đọc được',
  NOT EXISTS (SELECT FROM access.online_object WHERE digital_object_id = '00000000-0000-0000-0000-0000000000d1'));
UPDATE repository.file SET scan_status = 'clean' WHERE digital_object_id = '00000000-0000-0000-0000-0000000000d1';
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_be('Trường 2 không thấy tài liệu số hay hàng đợi của trường 1',
  NOT EXISTS (SELECT FROM access.online_object) AND NOT EXISTS (SELECT FROM discovery.index_queue));
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null
ROLLBACK TO tim_kiem;

-- Hàng đợi chỉ mục trang (docs/16)
INSERT INTO repository.digital_object (id, instance_id, label) VALUES
  ('00000000-0000-0000-0000-0000000000d9', '00000000-0000-0000-0000-0000000000b1', 'Bản quét');
INSERT INTO repository.file (id, digital_object_id, version, role, storage_key, media_type, byte_size, sha256, scan_status, processing)
VALUES ('00000000-0000-0000-0000-0000000000e9', '00000000-0000-0000-0000-0000000000d9', 1, 'reading', 'quet-1', 'application/pdf', 1,
        sha256('q'), 'clean', '{"removed": {}, "ocr": {"tried": 2, "recognised": 2, "skipped": 0}, "ocrProblem": null}');
DELETE FROM discovery.page_queue;
INSERT INTO repository.page_text (file_id, page, body) VALUES
  ('00000000-0000-0000-0000-0000000000e9', 1, 'đồng bằng sông Cửu Long'), ('00000000-0000-0000-0000-0000000000e9', 2, 'tỉnh Đồng Tháp');
SELECT pg_temp.must_be('Ghi chữ của một tệp nhiều trang: hàng đợi chỉ mục trang có đúng một dòng',
  (SELECT count(*) FROM discovery.page_queue WHERE file_id = '00000000-0000-0000-0000-0000000000e9') = 1);
SELECT pg_temp.must_fail('Không lưu trang chữ rỗng', $q$
  INSERT INTO repository.page_text (file_id, page, body) VALUES ('00000000-0000-0000-0000-0000000000e9', 3, '') $q$, '23514');
SELECT pg_temp.must_fail('Không lưu chữ cho tệp không có', $q$
  INSERT INTO repository.page_text (file_id, page, body) VALUES (uuidv7(), 1, 'x') $q$, '23503');
DELETE FROM discovery.page_queue;
DELETE FROM repository.page_text WHERE page = 2 AND file_id = '00000000-0000-0000-0000-0000000000e9';
SELECT pg_temp.must_be('Xoá chữ (có phiên bản mới) cũng báo chỉ mục trang', EXISTS (SELECT FROM discovery.page_queue));
SELECT set_config('app.tenant_id', '0000000b-0000-0000-0000-000000000000', true) \g /dev/null
SELECT pg_temp.must_be('Trường 2 không thấy chữ hay hàng đợi chỉ mục trang của trường 1',
  NOT EXISTS (SELECT FROM repository.page_text) AND NOT EXISTS (SELECT FROM discovery.page_queue));
SELECT pg_temp.must_fail('Trường 2 không ghi được chữ vào tệp của trường 1', $q$
  INSERT INTO repository.page_text (file_id, page, body) VALUES ('00000000-0000-0000-0000-0000000000e9', 5, 'x') $q$, '23503');
SELECT set_config('app.tenant_id', '0000000a-0000-0000-0000-000000000000', true) \g /dev/null

-- Nhật ký tìm kiếm ẩn danh
INSERT INTO discovery.search_log (query, results) VALUES ('mạng cảm biến', 0);
SELECT pg_temp.must_be('Nhật ký tìm kiếm không có cột nào chỉ ra người tìm',
  (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'discovery.search_log'::regclass AND attnum > 0)
  = ARRAY['tenant_id', 'id', 'searched_at', 'query', 'results', 'patron_group']);
SELECT pg_temp.must_fail('Nhật ký tìm kiếm chỉ nhận giờ đã làm tròn',
  $q$ INSERT INTO discovery.search_log (query, results, searched_at) VALUES ('x', 0, '2026-01-01 10:20:30+07') $q$, '23514');
INSERT INTO discovery.search_weekly (week, query, searches, misses) VALUES ('2026-01-05', '', 7, 2);
