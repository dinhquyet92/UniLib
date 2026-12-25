-- Ảnh nhận diện
SELECT pg_temp.must_fail('Ảnh đã xong phải có bản vẽ lại', $q$
  INSERT INTO platform.brand_image (kind, state, created_by)
  VALUES ('logo', 'done', '00000000-0000-0000-0000-000000000001') $q$, '23514');
SELECT pg_temp.must_fail('Ảnh đang chờ phải còn tệp gốc', $q$
  INSERT INTO platform.brand_image (kind, created_by) VALUES ('logo', '00000000-0000-0000-0000-000000000001') $q$, '23514');
