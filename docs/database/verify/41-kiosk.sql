-- SIP2 và trạm tự mượn (docs/dac-ta/api-cong-khai.md, mục 3.7)
INSERT INTO iam.person (id, external_id, full_name) VALUES ('41000000-0000-0000-0000-0000000000b1', 'KS-1', 'Bạn đọc bị chặn thẻ');
INSERT INTO iam.person (id, external_id, full_name) VALUES ('41000000-0000-0000-0000-0000000000b2', 'KS-2', 'Thủ thư gỡ chặn');
INSERT INTO iam.machine_client (id, client_id, name, scopes) VALUES ('41000000-0000-0000-0000-0000000000c1', 'tram-ks', 'Trạm thử', ARRAY['sip:session']);
INSERT INTO circulation.card_block (id, person_id, client_id, reason) VALUES
  ('41000000-0000-0000-0000-000000000001', '41000000-0000-0000-0000-0000000000b1', '41000000-0000-0000-0000-0000000000c1', 'Trạm giữ thẻ');
SELECT pg_temp.must_fail('Mỗi người chỉ một dòng chặn thẻ chưa gỡ',
  $q$ INSERT INTO circulation.card_block (person_id, reason) VALUES ('41000000-0000-0000-0000-0000000000b1', 'Lần hai') $q$, '23505');
SELECT pg_temp.must_fail('Gỡ chặn phải có người gỡ và lý do',
  $q$ UPDATE circulation.card_block SET released_at = now() WHERE id = '41000000-0000-0000-0000-000000000001' $q$, '23514');
UPDATE circulation.card_block SET released_at = now(), released_by = '41000000-0000-0000-0000-0000000000b2', release_reason = 'Bạn đọc đã xác nhận'
 WHERE id = '41000000-0000-0000-0000-000000000001';
INSERT INTO circulation.card_block (person_id, reason) VALUES ('41000000-0000-0000-0000-0000000000b1', 'Chặn lại sau khi đã gỡ');
INSERT INTO circulation.kiosk_operation (client_id, barcode, fingerprint, key)
  VALUES ('41000000-0000-0000-0000-0000000000c1', 'BC-KS', 'f1', 'k1');
SELECT pg_temp.must_fail('Mỗi cuốn một thao tác gần nhất ở mỗi trạm',
  $q$ INSERT INTO circulation.kiosk_operation (client_id, barcode, fingerprint, key)
      VALUES ('41000000-0000-0000-0000-0000000000c1', 'BC-KS', 'f2', 'k2') $q$, '23505');
INSERT INTO circulation.kiosk_station (client_id, sip_commands) VALUES ('41000000-0000-0000-0000-0000000000c1', ARRAY['01']);
SELECT pg_temp.must_fail('Lệnh SIP2 bật theo trạm phải nằm trong danh sách hỗ trợ',
  $q$ UPDATE circulation.kiosk_station SET sip_commands = ARRAY['15'] $q$, '23514');
SET LOCAL app.tenant_id = '0000000b-0000-0000-0000-000000000000';
SELECT pg_temp.must_be('Trường 2 không thấy chặn thẻ, thao tác, cấu hình trạm của trường 1',
  NOT EXISTS (SELECT FROM circulation.card_block) AND NOT EXISTS (SELECT FROM circulation.kiosk_operation)
  AND NOT EXISTS (SELECT FROM circulation.kiosk_station));
SELECT pg_temp.must_fail('Trường 2 không đặt cấu hình cho trạm của trường 1',
  $q$ INSERT INTO circulation.kiosk_station (client_id) VALUES ('41000000-0000-0000-0000-0000000000c1') $q$, '23503');
