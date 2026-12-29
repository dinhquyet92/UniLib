-- Dữ liệu cá nhân: yêu cầu và đồng ý chỉ thêm, hạn hợp lệ.
INSERT INTO privacy.request (id, person_id, kind, ack_due_at, due_at) VALUES
  ('90000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001', 'erase', now() + interval '2 days', now() + interval '20 days');
INSERT INTO privacy.request_event (id, request_id, actor_id, event) VALUES
  ('90000000-0000-0000-0000-000000000011', '90000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001', 'received');
INSERT INTO privacy.consent_event (id, person_id, purpose, granted, version, channel) VALUES
  ('90000000-0000-0000-0000-000000000021', '00000000-0000-0000-0000-000000000001', 'ai', true, 'v1', 'web');

SELECT pg_temp.must_fail('Vết yêu cầu chỉ thêm, không sửa', $q$UPDATE privacy.request_event SET event = 'done' WHERE id = '90000000-0000-0000-0000-000000000011'$q$, 'P0001');
SELECT pg_temp.must_fail('Vết yêu cầu chỉ thêm, không xoá', $q$DELETE FROM privacy.request_event WHERE id = '90000000-0000-0000-0000-000000000011'$q$, 'P0001');
SELECT pg_temp.must_fail('Đồng ý chỉ thêm, không sửa', $q$UPDATE privacy.consent_event SET granted = false WHERE id = '90000000-0000-0000-0000-000000000021'$q$, 'P0001');
SELECT pg_temp.must_fail('Đồng ý chỉ thêm, không xoá', $q$DELETE FROM privacy.consent_event WHERE id = '90000000-0000-0000-0000-000000000021'$q$, 'P0001');
SELECT pg_temp.must_fail('Loại yêu cầu phải đúng', $q$INSERT INTO privacy.request (person_id, kind, ack_due_at, due_at) VALUES ('00000000-0000-0000-0000-000000000001', 'khac', now(), now())$q$, '23514');
SELECT pg_temp.must_fail('Hạn phản hồi không muộn hơn hạn thực hiện', $q$INSERT INTO privacy.request (person_id, kind, ack_due_at, due_at) VALUES ('00000000-0000-0000-0000-000000000001', 'rectify', now() + interval '3 days', now())$q$, '23514');
SELECT pg_temp.must_fail('Đã xong thì phải có ngày đóng', $q$UPDATE privacy.request SET state = 'done' WHERE id = '90000000-0000-0000-0000-000000000001'$q$, '23514');
SELECT pg_temp.must_fail('Gia hạn phải nêu lý do', $q$UPDATE privacy.request SET extended_until = due_at + interval '5 days' WHERE id = '90000000-0000-0000-0000-000000000001'$q$, '23514');
SELECT pg_temp.must_fail('Mục đích đồng ý phải đúng', $q$INSERT INTO privacy.consent_event (person_id, purpose, granted, version, channel) VALUES ('00000000-0000-0000-0000-000000000001', 'khac', true, 'v1', 'web')$q$, '23514');

-- Xoá dữ liệu cá nhân: hai người khác nhau, dấu danh tính đã xoá, bản ghi chỉ được mất người khi đã đóng.
SELECT pg_temp.must_fail('Người duyệt xoá phải khác người xin', $q$UPDATE privacy.request SET erase_requested_by = '00000000-0000-0000-0000-000000000001', erase_approved_by = '00000000-0000-0000-0000-000000000001' WHERE id = '90000000-0000-0000-0000-000000000001'$q$, '23514');
SELECT pg_temp.must_fail('Dấu danh tính đã xoá phải dài 32 byte', $q$INSERT INTO privacy.erased_identity (code_hash) VALUES ('\x00'::bytea)$q$, '23514');
INSERT INTO privacy.erased_identity (code_hash, request_id) VALUES (decode(repeat('ab', 32), 'hex'), '90000000-0000-0000-0000-000000000001');
SELECT pg_temp.must_fail('Một danh tính chỉ ghi dấu một lần', $q$INSERT INTO privacy.erased_identity (code_hash) VALUES (decode(repeat('ab', 32), 'hex'))$q$, '23505');
SELECT pg_temp.must_fail('Đặt chỗ còn hiệu lực không được mất người', $q$INSERT INTO space.booking (room_id, person_id, slot, state) VALUES (gen_random_uuid(), NULL, tstzrange(now(), now() + interval '1 hour'), 'booked')$q$, '23514');
