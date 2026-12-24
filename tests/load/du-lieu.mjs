// Dữ liệu tổng hợp cho kiểm thử tải. Không dùng dữ liệu thật nào.
export const CHU_DE = [
  'Giải tích', 'Đại số tuyến tính', 'Cấu trúc dữ liệu', 'Kinh tế vi mô', 'Luật dân sự', 'Vật lý đại cương',
  'Hoá học hữu cơ', 'Triết học', 'Trí tuệ nhân tạo', 'Cơ học kết cấu', 'Quản trị kinh doanh', 'Văn học Việt Nam',
  'Sinh học phân tử', 'Mạng máy tính', 'Xác suất thống kê', 'Kế toán tài chính', 'Giáo dục học', 'Môi trường đô thị',
  'Điện tử công suất', 'Lịch sử Việt Nam', 'Nhập môn lập trình', 'Kỹ thuật thuỷ lợi', 'Dược lý học', 'Tâm lý học',
];
const DANG = ['Giáo trình', 'Bài tập', 'Nghiên cứu', 'Tuyển tập', 'Cơ sở', 'Ứng dụng', 'Phương pháp', 'Chuyên đề'];
const DUOI = ['nâng cao', 'đại cương', 'cho kỹ sư', 'trong thực tiễn', 'hiện đại', 'ở Việt Nam', 'dành cho sinh viên', 'thế hệ mới'];
const HO = ['Nguyễn', 'Trần', 'Lê', 'Phạm', 'Hoàng', 'Vũ', 'Đặng', 'Bùi', 'Đỗ', 'Ngô'];
const DEM = ['Văn', 'Thị', 'Hữu', 'Minh', 'Thanh', 'Quốc', 'Ngọc', 'Đức'];
const TEN = ['An', 'Bình', 'Chi', 'Dũng', 'Giang', 'Hà', 'Khoa', 'Linh', 'Nam', 'Phúc', 'Quân', 'Sơn', 'Trang', 'Uyên', 'Vinh'];

export const SO_CO_SO = 3;
/** Mỗi bạn đọc trong số này đã mượn sẵn 2 cuốn (chưa quá hạn), để quầy không chạy trên bảng rỗng. */
export const banInDangMuon = (soBanDoc) => Math.min(soBanDoc * 2, 8000);
export const maVach = (n) => `TAI${String(n).padStart(7, '0')}`;

const mang = (ds) => `(ARRAY[${ds.map((s) => `'${s.replaceAll("'", "''")}'`).join(',')}])`;
const chon = (ds, bieuThuc) => `${mang(ds)}[1 + ((${bieuThuc}) % ${ds.length})]`;
/** Số giả ngẫu nhiên nhưng lặp lại được, để hai lần dựng ra cùng một bộ dữ liệu. */
const bam = (cot, muoi) => `abs(hashint4((${cot}) * 31 + ${muoi}) % 1000000)`;

/** Kịch bản psql, chạy bằng tài khoản quản trị sau khi đã tạo trường. */
export function seedSql({ slug, soBieuGhi, soBanIn, soBanDoc, soThuThu }) {
  return `
\\set ON_ERROR_STOP 1
BEGIN;
SELECT set_config('app.tenant_id', id::text, true) FROM tenancy.tenant WHERE slug = '${slug}' \\g /dev/null

INSERT INTO iam.library (code, name) SELECT 'CS' || n, jsonb_build_object('vi', 'Cơ sở ' || n) FROM generate_series(1, ${SO_CO_SO}) n;

CREATE TEMP TABLE bg ON COMMIT DROP AS
  SELECT n, uuidv7() AS id FROM generate_series(1, ${soBieuGhi}) n;
CREATE UNIQUE INDEX ON bg (n);

INSERT INTO catalog.instance (id, kind, title, language, publisher, published_year, abstract, visibility, first_public_at)
SELECT id,
  (ARRAY['book','book','book','book','book','textbook','textbook','thesis','thesis','article'])[1 + ${bam('n', 1)} % 10],
  ${chon(DANG, bam('n', 2))} || ' ' || ${chon(CHU_DE, bam('n', 3))} || ' ' || ${chon(DUOI, bam('n', 4))} || ', tập ' || n,
  CASE WHEN ${bam('n', 5)} % 5 = 0 THEN 'en' ELSE 'vi' END,
  'Nhà xuất bản Thử tải', 2000 + ${bam('n', 6)} % 27,
  jsonb_build_object('vi', 'Tài liệu trình bày ' || ${chon(CHU_DE, bam('n', 3))} || ' theo hướng ' || ${chon(DUOI, bam('n', 7))}
    || ', kèm ví dụ và bài tập về ' || ${chon(CHU_DE, bam('n', 8))} || '.'),
  'public', now() - make_interval(days => ${bam('n', 9)} % 900)
FROM bg;

CREATE TEMP TABLE tg ON COMMIT DROP AS
  SELECT n, uuidv7() AS id, ${chon(HO, bam('n', 10))} || ' ' || ${chon(DEM, bam('n', 11))} || ' ' || ${chon(TEN, bam('n', 12))} AS ten
    FROM generate_series(1, 3000) n;
CREATE UNIQUE INDEX ON tg (n);
INSERT INTO catalog.authority (id, kind, label) SELECT id, 'person', ten FROM tg;
INSERT INTO catalog.contribution (instance_id, position, authority_id, display_name)
SELECT bg.id, p, tg.id, tg.ten FROM bg CROSS JOIN generate_series(1, 2) p
  JOIN tg ON tg.n = 1 + ${bam('bg.n', 13)} % 2999 + (p - 1)
 WHERE p = 1 OR bg.n % 3 = 0;

CREATE TEMP TABLE cd ON COMMIT DROP AS
  SELECT row_number() OVER () AS n, uuidv7() AS id, ten FROM unnest(${mang(CHU_DE)}) ten;
INSERT INTO catalog.authority (id, kind, label) SELECT id, 'subject', ten FROM cd;
INSERT INTO catalog.instance_subject (instance_id, authority_id)
SELECT bg.id, cd.id FROM bg JOIN cd ON cd.n = 1 + ${bam('bg.n', 3)} % ${CHU_DE.length};

-- ISBN-13 đúng số kiểm tra
INSERT INTO catalog.identifier (instance_id, scheme, value)
SELECT id, 'isbn', body || ((10 - (SELECT sum(substr(body, i, 1)::int * CASE WHEN i % 2 = 0 THEN 3 ELSE 1 END) FROM generate_series(1, 12) i) % 10) % 10)
  FROM (SELECT id, '978604' || lpad(n::text, 6, '0') AS body FROM bg) x;

CREATE TEMP TABLE cs ON COMMIT DROP AS SELECT row_number() OVER (ORDER BY code) AS n, id FROM iam.library;
INSERT INTO catalog.item (instance_id, library_id, barcode, call_number, shelf)
SELECT bg.id, cs.id, 'TAI' || lpad(i::text, 7, '0'), '005.' || (i % 1000), 'K' || (i % 200)
  FROM generate_series(1, ${soBanIn}) i
  JOIN bg ON bg.n = 1 + (i - 1) % ${soBieuGhi}
  JOIN cs ON cs.n = 1 + i % ${SO_CO_SO};

CREATE TEMP TABLE bd ON COMMIT DROP AS SELECT n, uuidv7() AS id FROM generate_series(1, ${soBanDoc}) n;
CREATE UNIQUE INDEX ON bd (n);
INSERT INTO iam.person (id, external_id, idp_subject, email, full_name)
SELECT id, 'SV' || lpad(n::text, 6, '0'), 'bd-' || n, 'sv' || n || '@thu.example',
       ${chon(HO, bam('n', 14))} || ' ' || ${chon(DEM, bam('n', 15))} || ' ' || ${chon(TEN, bam('n', 16))}
  FROM bd;
INSERT INTO iam.affiliation (person_id, kind, valid)
SELECT id, 'undergraduate', daterange(current_date - 1000, current_date + 1000) FROM bd;

INSERT INTO iam.person (external_id, idp_subject, full_name, source)
SELECT 'TT' || n, 'thuthu-' || n, 'Thủ thư thử tải ' || n, 'local' FROM generate_series(1, ${soThuThu}) n;
INSERT INTO iam.role_grant (person_id, role) SELECT id, 'circulation_desk' FROM iam.person WHERE external_id LIKE 'TT%';

INSERT INTO circulation.rule (priority, max_loans, loan_days, max_renewals, fine_per_day, fine_cap)
VALUES (10, 5, 14, 2, 2000, 100000);

-- Lịch sử đã trả (trong 90 ngày, chưa bị ẩn danh) và sách đang mượn
INSERT INTO circulation.loan (item_id, person_id, library_id, checked_out_at, due_at, returned_at, outcome, rule_snapshot)
SELECT i.id, bd.id, i.library_id, now() - interval '60 days', now() - interval '46 days', now() - interval '50 days', 'returned', r.rule
  FROM generate_series(1, ${soBanIn * 2}) k
  JOIN catalog.item i ON i.barcode = 'TAI' || lpad((1 + (k - 1) % ${soBanIn})::text, 7, '0')
  JOIN bd ON bd.n = 1 + k % ${soBanDoc},
  (SELECT jsonb_build_object('priority', 10, 'maxLoans', 5, 'loanDays', 14, 'maxRenewals', 2, 'finePerDay', 2000,
     'fineCap', 100000, 'maxHolds', 5, 'holdPickupDays', 3, 'maxDebt', 0, 'lostFee', 0) AS rule) r;
INSERT INTO circulation.loan (item_id, person_id, library_id, due_at, rule_snapshot)
SELECT i.id, bd.id, i.library_id, now() + interval '10 days', o.rule_snapshot
  FROM generate_series(1, ${banInDangMuon(soBanDoc)}) k
  JOIN catalog.item i ON i.barcode = 'TAI' || lpad(k::text, 7, '0')
  JOIN bd ON bd.n = 1 + (k - 1) % ${soBanDoc},
  (SELECT rule_snapshot FROM circulation.loan LIMIT 1) o;
COMMIT;
ANALYZE;
`;
}
