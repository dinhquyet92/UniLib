-- Phòng
INSERT INTO space.room (id, library_id, name, capacity) VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000a1', 'P.201', 6);
INSERT INTO space.booking (room_id, person_id, slot) VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000001',
   '[2027-01-05 08:00+07,2027-01-05 10:00+07)');
SELECT pg_temp.must_fail('Không đặt chồng giờ cùng phòng', $q$
  INSERT INTO space.booking (room_id, person_id, slot) VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000002',
   '[2027-01-05 09:00+07,2027-01-05 11:00+07)') $q$, '23P01');
INSERT INTO space.booking (room_id, person_id, slot) VALUES      -- nối tiếp thì được
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000002',
   '[2027-01-05 10:00+07,2027-01-05 11:00+07)');
