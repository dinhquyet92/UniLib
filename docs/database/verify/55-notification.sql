-- Thông báo cho bạn đọc
SELECT pg_temp.must_be('Giờ yên lặng: trong ngày, qua nửa đêm, và không đặt',
  notification.quiet_at('12:30', '12:00', '13:00') AND NOT notification.quiet_at('13:00', '12:00', '13:00')
  AND notification.quiet_at('23:00', '21:00', '07:00') AND notification.quiet_at('06:59', '21:00', '07:00')
  AND NOT notification.quiet_at('07:00', '21:00', '07:00') AND NOT notification.quiet_at('03:00', NULL, NULL));
INSERT INTO notification.preference (person_id, quiet_from, quiet_to) VALUES ('00000000-0000-0000-0000-000000000001', '22:00', '06:00');
SELECT pg_temp.must_fail('Giờ yên lặng phải có đủ hai đầu',
  $q$ UPDATE notification.preference SET quiet_to = NULL WHERE person_id = '00000000-0000-0000-0000-000000000001' $q$, '23514');
SELECT pg_temp.must_fail('Hai đầu giờ yên lặng không được trùng nhau',
  $q$ UPDATE notification.preference SET quiet_to = '22:00' WHERE person_id = '00000000-0000-0000-0000-000000000001' $q$, '23514');
SELECT pg_temp.must_fail('Tiêu đề thư không có xuống dòng (chống chèn header)',
  $q$ INSERT INTO notification.template (key, lang, subject, body) VALUES ('x', 'vi', E'a\r\nBcc: b@c.d', 'x') $q$, '23514');
INSERT INTO notification.template (key, lang, subject, body) VALUES ('x', 'vi', 'a', 'x');
INSERT INTO notification.message (id, person_id, template) VALUES
  ('55000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001', 'x');
SELECT pg_temp.must_fail('Thư đã gửi phải có thời điểm xong',
  $q$ UPDATE notification.message SET status = 'sent' WHERE id = '55000000-0000-0000-0000-000000000001' $q$, '23514');
SET LOCAL app.tenant_id = '0000000b-0000-0000-0000-000000000000';
SELECT pg_temp.must_fail('Không gửi thông báo cho người của trường khác',
  $q$ INSERT INTO notification.message (person_id, template) VALUES ('00000000-0000-0000-0000-000000000001', 'x') $q$, '23503');
