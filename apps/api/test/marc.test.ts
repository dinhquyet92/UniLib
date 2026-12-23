import { describe, expect, it } from 'vitest';
import { titleSimilarity } from '../src/modules/catalog/duplicates.js';
import { normalizeDoi, normalizeIsbn, normalizeIssn } from '../src/modules/catalog/identifiers.js';
import { parseIso2709, toIso2709 } from '../src/modules/catalog/marc/iso2709.js';
import { derive, kindFits, merge } from '../src/modules/catalog/marc/mapping.js';
import { parseMarcXml, toMarcXml } from '../src/modules/catalog/marc/marcxml.js';
import { fromText, type MarcRecord, toText } from '../src/modules/catalog/marc/record.js';
import type { RecordForm } from '../src/modules/catalog/record-form.js';

/** Biểu ghi cố tình khó: trường lạ, trường lặp, trường con lặp, ký tự trùng dấu quy ước, khoảng trắng ở cuối. */
const HARD = `=LDR  01234cam\\a2200289\\i\\4500
=001  oc{lcub}m{rcub}0001
=005  20240131101500.0
=008  240131s2023\\\\\\\\vm\\a\\\\\\\\\\b\\\\\\\\001\\0\\vie\\d
=020  \\\\$a978-0-306-40615-7 (bìa cứng) :$c{dollar}20
=020  \\\\$z9780000000000
=035  \\\\$a(OCoLC)123$9lạ
=041  1\\$avie$heng
=100  1\\$aNguyễn, Văn A,$d1970-$0(orcid)0000-0001
=245  10$aGiải tích :$blý thuyết và bài tập /$cNguyễn Văn A ; Trần Thị B dịch.
=264  \\1$aHà Nội :$bNxb Giáo dục,$c2023.
=300  \\\\$a320 tr. :$bminh hoạ ;$c24 cm
=490  1\\$aTủ sách  hai dấu cách $v3
=520  \\\\$aSách trình bày giới hạn và đạo hàm.
=520  \\\\$aA textbook on calculus.
=520  1\\$aBài điểm sách, không phải tóm tắt
=650  \\4$aGiải tích$xBài tập
=650  \\4$aToán học$0(vn)123
=653  \\\\$ađạo hàm$atích phân
=700  1\\$aTrần, Thị B,$engười dịch$4trl
=700  1\\$aSmith, J.$tCalculus
=852  \\\\$aTV$bKho 1$hQA300 {bsol} {dollar}5
=9XX  z!$!mã lạ$atrống$b`;
const hard = fromText(HARD);
const created = { id: '019b45c2-11aa-7d20-8d0e-6a1b1c9e0f42', at: new Date('2026-12-23T00:00:00Z') };
const edit = (record: MarcRecord, change: Partial<RecordForm>) => merge(record, { ...derive(record).form, ...change }, created);
/** Những dòng khác nhau giữa hai biểu ghi. */
const diff = (a: MarcRecord, b: MarcRecord) => {
  const [x, y] = [toText(a).split('\n'), toText(b).split('\n')];
  return { mất: x.filter((line) => !y.includes(line)), thêm: y.filter((line) => !x.includes(line)) };
};

describe('Đọc và ghi MARC', () => {
  it('Ba định dạng: đọc rồi ghi không mất gì, kể cả trường lạ và khoảng trắng', () => {
    expect(toText(hard)).toBe(HARD);
    const iso = toIso2709(hard);
    const [fromIso] = parseIso2709(iso, 10);
    expect(fromIso).toMatchObject({ errors: [], warnings: [] });
    expect(fromIso!.record!.fields).toEqual(hard.fields);
    expect(toIso2709(fromIso!.record!).equals(iso)).toBe(true); // giống từng byte
    expect(Number(iso.toString('latin1', 0, 5))).toBe(iso.length);
    const [fromXml] = parseMarcXml(toMarcXml([hard]), 10).records;
    expect(fromXml).toEqual({ record: hard, errors: [], warnings: [] });
  });

  it('Ngẫu nhiên 500 biểu ghi: ISO 2709, MARCXML và dạng chữ đều đi về nguyên vẹn', () => {
    let seed = 42;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const chars = [...'aZ09 $\\{}<>&"\'=\n\r\tđấ漢😀́  |'];
    const text = () => Array.from({ length: random(12) }, () => chars[random(chars.length)]).join('');
    for (let i = 0; i < 500; i++) {
      const record: MarcRecord = {
        leader: '00000nam a2200000 i 4500',
        fields: Array.from({ length: random(8) }, () => {
          const tag = String(random(999)).padStart(3, '0');
          return tag.startsWith('00') ? { tag, value: text() } : {
            tag, ind1: ' 1\\$'[random(4)]!, ind2: ' 0{a'[random(4)]!,
            subfields: Array.from({ length: random(4) }, () => ({ code: 'ab9$\\='[random(6)]!, value: text() })),
          };
        }),
      };
      expect(fromText(toText(record))).toEqual(record);
      expect(parseIso2709(toIso2709(record), 5)[0]!.record!.fields).toEqual(record.fields);
      expect(parseMarcXml(toMarcXml([record]), 5).records[0]!.record).toEqual(record);
    }
  });

  it('Một biểu ghi hỏng không làm mất biểu ghi khác, và lỗi nói rõ vì sao', () => {
    const good = toIso2709(hard);
    const broken = Buffer.from(good);
    broken.write('XXXXX', 12);
    const marc8 = Buffer.from(good);
    marc8[9] = 0x20;
    marc8[good.indexOf(Buffer.from('ễ'))] = 0xff;
    const parsed = parseIso2709(Buffer.concat([good, broken, Buffer.from('\r\n'), marc8, good, good.subarray(0, 100)]), 10);
    expect(parsed.map(({ errors }) => errors.length)).toEqual([0, 1, 1, 0, 1]);
    expect(parsed[1]!.errors[0]).toMatch(/đầu biểu/);
    expect(parsed[2]!.errors[0]).toMatch(/MARC-8/);
    expect(parsed[4]!.errors[0]).toMatch(/cắt ngang/);
  });

  it('Bảng thư mục đếm ký tự thay vì byte vẫn đọc được, có cảnh báo', () => {
    const iso = toIso2709(fromText('=LDR  00000nam\\a2200000\\i\\4500\n=100  1\\$aNguyễn\n=245  10$aGiải tích'));
    iso.write('100001000000245001400010', 24, 'latin1');
    const [parsed] = parseIso2709(iso, 1);
    expect(parsed!.errors).toEqual([]);
    expect(parsed!.warnings[0]).toMatch(/Bảng thư mục/);
    expect(derive(parsed!.record!).form.title).toBe('Giải tích');
  });

  it('XML: từ chối DOCTYPE, thực thể lạ và tệp hỏng', () => {
    expect(() => parseMarcXml('<!DOCTYPE a [<!ENTITY x "y">]><record><leader>&x;</leader></record>', 5)).toThrow(/DOCTYPE/);
    expect(() => parseMarcXml('<record><leader>&x;</leader></record>', 5)).toThrow(/hỏng/);
    expect(() => parseMarcXml('<collection><record>', 5)).toThrow(/hỏng/);
  });

  it('Dạng chữ gõ sai thì báo đúng dòng', () => {
    const head = '=LDR  00000nam\\a2200000\\i\\4500\n';
    expect(() => fromText(`${head}245 10$aX`)).toThrow('Dòng 2');
    expect(() => fromText(`${head}=245  10aX`)).toThrow('Dòng 2');
    expect(() => fromText(`${head}=245  10$aGiá $`)).toThrow('{dollar}');
    expect(() => fromText(`${head}=245  10$a{abc}`)).toThrow('{abc}');
    expect(() => fromText('=245  10$aX')).toThrow('LDR');
  });
});

describe('MARC và biểu mẫu', () => {
  it('Đọc ra đúng các trường hay dùng', () => {
    expect(derive(hard).form).toEqual({
      kind: 'book', title: 'Giải tích', subtitle: 'lý thuyết và bài tập', language: 'vi',
      publisher: 'Nxb Giáo dục', publishedYear: 2023,
      abstract: { vi: 'Sách trình bày giới hạn và đạo hàm.', en: 'A textbook on calculus.' },
      contributors: [{ name: 'Nguyễn, Văn A', role: 'author' }, { name: 'Trần, Thị B', role: 'translator' }],
      subjects: ['Giải tích -- Bài tập', 'Toán học', 'đạo hàm', 'tích phân'],
      isbn: ['9780306406157'], issn: [], doi: [],
    });
  });

  it('Không đổi gì thì MARC giữ y nguyên', () => {
    expect(merge(hard, derive(hard).form, created)).toEqual(hard);
  });

  it('Đổi mục nào chỉ trường MARC đó đổi', () => {
    expect(diff(hard, edit(hard, { title: 'Giải tích 1' }))).toEqual({
      mất: ['=245  10$aGiải tích :$blý thuyết và bài tập /$cNguyễn Văn A ; Trần Thị B dịch.'],
      thêm: ['=245  10$aGiải tích 1 :$blý thuyết và bài tập /$cNguyễn Văn A ; Trần Thị B dịch.'],
    });
    expect(diff(hard, edit(hard, { publishedYear: 2024 }))).toEqual({
      mất: ['=008  240131s2023\\\\\\\\vm\\a\\\\\\\\\\b\\\\\\\\001\\0\\vie\\d', '=264  \\1$aHà Nội :$bNxb Giáo dục,$c2023.'],
      thêm: ['=008  240131s2024\\\\\\\\vm\\a\\\\\\\\\\b\\\\\\\\001\\0\\vie\\d', '=264  \\1$aHà Nội :$bNxb Giáo dục,$c2024.'],
    });
    expect(diff(hard, edit(hard, { subjects: ['Toán học', 'đạo hàm', 'Mới'] }))).toEqual({
      mất: ['=650  \\4$aGiải tích$xBài tập', '=653  \\\\$ađạo hàm$atích phân'],
      thêm: ['=650  \\4$aMới', '=653  \\\\$ađạo hàm'],
    });
    // Thêm một biên tập: năm sinh, mã ORCID của tác giả cũ và trường 700 $t đều còn.
    const { contributors } = derive(hard).form;
    expect(diff(hard, edit(hard, { contributors: [...contributors, { name: 'Lê C', role: 'editor' }] }))).toEqual({
      mất: [], thêm: ['=700  0\\$aLê C$echủ biên$4edt'],
    });
    // Xoá ISBN: giá tiền cùng trường và số ISBN hỏng ghi ở $z vẫn còn.
    expect(diff(hard, edit(hard, { isbn: [] }))).toEqual({
      mất: ['=020  \\\\$a978-0-306-40615-7 (bìa cứng) :$c{dollar}20'], thêm: ['=020  \\\\$c{dollar}20'],
    });
  });

  it('Ghi biểu mẫu vào MARC rồi đọc lại ra đúng biểu mẫu, có hay không có bản gốc', () => {
    const forms: Partial<RecordForm>[] = [
      { title: 'Nhan đề khác', subtitle: null }, { publisher: null, publishedYear: null }, { publisher: 'Nxb Mới' },
      { language: 'en' }, { language: 'ja' }, { abstract: { vi: null, en: 'Only English.' } }, { contributors: [] },
      { contributors: [{ name: 'Trần, Thị B', role: 'author' }, { name: 'Nguyễn, Văn A', role: 'advisor' }] },
      { subjects: [] }, { isbn: ['9780306406157', '9786040000002'], doi: ['10.1234/abc'], issn: ['0378-5955'] },
      { kind: 'thesis' }, { kind: 'journal' }, { kind: 'article' }, { kind: 'dataset' }, { kind: 'map' },
    ];
    for (const change of forms) {
      const form = { ...derive(hard).form, ...change };
      for (const original of [hard, null]) expect(derive(merge(original, form, created)).form, JSON.stringify(change)).toEqual(form);
    }
    expect(toText(merge(null, { ...derive(hard).form, kind: 'textbook' }, created))).toContain(`=001  ${created.id}`);
  });

  it('Học liệu điện tử và khoá học là tệp máy tính trong MARC; sửa mục khác không làm mất loại', () => {
    for (const kind of ['learning_object', 'learning_resource'] as const) {
      const record = edit(hard, { kind });
      expect(record.leader.slice(6, 8)).toBe('mm');
      expect(kindFits(kind, derive(record).form.kind), kind).toBe(true);
      const renamed = merge(record, { ...derive(record).form, kind, title: 'Khác' }, created);
      expect(renamed.leader).toBe(record.leader);
      expect(derive(merge(record, { ...derive(record).form, kind: 'thesis' }, created)).form.kind).toBe('thesis');
    }
    expect(kindFits('learning_object', 'book')).toBe(false);
  });

  it('Bỏ loại luận văn thì mới bỏ trường 502; giáo trình và sách chung một mã MARC', () => {
    const thesis = fromText(`${HARD}\n=502  \\\\$aLuận văn thạc sĩ$cTrường$d2023`);
    expect(derive(thesis).form.kind).toBe('thesis');
    expect(edit(thesis, { title: 'Khác' }).fields).toContainEqual(thesis.fields.at(-1));
    expect(edit(hard, { kind: 'textbook' })).toEqual(hard);
  });
});

describe('Số định danh và nhan đề gần giống', () => {
  it('Kiểm số kiểm tra', () => {
    expect(normalizeIsbn('0-306-40615-2')).toBe('9780306406157');
    expect(normalizeIsbn('0-8044-2957-X')).toBe('9780804429573');
    for (const bad of ['0-306-40615-3', '9780306406158', '1230306406157', '', '978030640615']) expect(normalizeIsbn(bad), bad).toBeNull();
    expect(normalizeIssn('03785955')).toBe('0378-5955');
    expect(normalizeIssn('2434-561x')).toBe('2434-561X');
    expect(normalizeIssn('0378-5954')).toBeNull();
    expect(normalizeDoi('https://doi.org/10.1000/ABC')).toBe('10.1000/abc');
    expect(normalizeDoi('11.1000/abc')).toBeNull();
  });

  it('Sai một chữ là gần giống; khác số tập là cuốn khác', () => {
    expect(titleSimilarity('mang cam bien khong day', 'mang cam bien khong dey')).toBeGreaterThan(0.85);
    expect(titleSimilarity('giao trinh giai tich', 'giai tich')).toBe(1);
    expect(titleSimilarity('giai tich 1', 'giai tich 2')).toBe(0);
    expect(titleSimilarity('giai tich i', 'giai tich ii')).toBe(0);
    expect(titleSimilarity('giai tich', 'dai so tuyen tinh')).toBeLessThan(0.5);
  });
});
