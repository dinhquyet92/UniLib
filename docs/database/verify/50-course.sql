-- Học liệu theo học phần (docs/15)
INSERT INTO course.course (id, code, title) VALUES
  ('00000000-0000-0000-0000-0000000000f1', 'MAT101', '{"vi":"Giải tích 1"}');
INSERT INTO catalog.instance (id, kind, title) VALUES
  ('00000000-0000-0000-0000-0000000000b7', 'book', 'Bài tập giải tích'),
  ('00000000-0000-0000-0000-0000000000b8', 'book', 'Bài tập giải tích, bản khác');
INSERT INTO course.reading_item (course_id, instance_id, requirement, matched_by) VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000b1', 'textbook', 'isbn');
INSERT INTO course.reading_item (course_id, requirement, citation, citation_key, suggested_id) VALUES
  ('00000000-0000-0000-0000-0000000000f1', 'required', '{"title":"Bai tap giai tich"}', 'k1', '00000000-0000-0000-0000-0000000000b8');
SELECT pg_temp.must_fail('Dòng học liệu không có biểu ghi thì phải có nguyên văn đề cương',
  $q$ INSERT INTO course.reading_item (course_id, requirement) VALUES ('00000000-0000-0000-0000-0000000000f1', 'required') $q$, '23514');
SELECT pg_temp.must_fail('Đã gắn biểu ghi thì không còn gợi ý',
  $q$ UPDATE course.reading_item SET instance_id = '00000000-0000-0000-0000-0000000000b7', matched_by = 'librarian' WHERE citation_key = 'k1' $q$, '23514');
SELECT pg_temp.must_fail('Gắn biểu ghi thì phải ghi ai gắn',
  $q$ UPDATE course.reading_item SET instance_id = '00000000-0000-0000-0000-0000000000b7', suggested_id = NULL WHERE citation_key = 'k1' $q$, '23514');
SELECT pg_temp.must_fail('Nhập lại cùng dòng đề cương không sinh dòng thứ hai',
  $q$ INSERT INTO course.reading_item (course_id, requirement, citation, citation_key)
      VALUES ('00000000-0000-0000-0000-0000000000f1', 'required', '{"title":"x"}', 'k1') $q$, '23505');
SELECT pg_temp.must_fail('Một biểu ghi chỉ một lần trong danh mục của một học phần',
  $q$ INSERT INTO course.reading_item (course_id, instance_id, requirement, matched_by)
      VALUES ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000b1', 'recommended', 'librarian') $q$, '23505');
SELECT pg_temp.must_fail('Nguyên văn đề cương phải có nhan đề',
  $q$ INSERT INTO course.reading_item (course_id, requirement, citation, citation_key)
      VALUES ('00000000-0000-0000-0000-0000000000f1', 'required', '{"year":2020}', 'k2') $q$, '23514');
SELECT pg_temp.must_fail('Lần nhập tệp phải ghi ai nhập và tên tệp',
  $q$ INSERT INTO course.feed_import (kind, source) VALUES ('readings', 'csv') $q$, '23514');
SELECT pg_temp.must_fail('Biểu ghi đang có trong học phần thì không xoá được',
  $q$ DELETE FROM catalog.instance WHERE id = '00000000-0000-0000-0000-0000000000b1' $q$, '23503');
DELETE FROM catalog.instance WHERE id = '00000000-0000-0000-0000-0000000000b8';
SELECT pg_temp.must_be('Xoá biểu ghi đang được gợi ý chỉ bỏ gợi ý, giữ dòng đề cương',
  (SELECT suggested_id IS NULL AND citation->>'title' = 'Bai tap giai tich' FROM course.reading_item WHERE citation_key = 'k1'));
