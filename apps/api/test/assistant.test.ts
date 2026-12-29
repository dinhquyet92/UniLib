// Nền trợ lý AI (docs/dac-ta/assistant.md): lọc quyền trước truy xuất, chỉ mục chỉ có tài liệu được phép, hạn mức, kiểm trích dẫn.
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { TestIdp } from '@unilib/test-idp';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { Database } from '../src/database/database.js';
import { readableBy } from '../src/modules/access/public/readable.js';
import { redact } from '../src/modules/assistant/assistant.js';
import { chooseProvider } from '../src/modules/assistant/assistant.module.js';
import { fuse } from '../src/modules/assistant/chunk-index.js';
import { split } from '../src/modules/assistant/chunks.js';
import { verify } from '../src/modules/assistant/citations.js';
import { Assistant } from '../src/modules/assistant/public/ask.js';
import { Budget } from '../src/modules/assistant/public/budget.js';
import { BudgetExceeded } from '../src/modules/assistant/public/errors.js';
import { Retriever } from '../src/modules/assistant/public/retriever.js';
import { opensearch, type Recorder, startApp, World } from './assistant-world.js';
import { createSchool, type School } from './schools.js';

describe('Phần không cần dịch vụ', () => {
  it('Cắt đoạn: phủ hết trang, có gối nhau, không cắt giữa từ', () => {
    const body = Array.from({ length: 400 }, (_, n) => `Câu số ${n} nói về tưới tiêu${n % 7 ? '.' : ',\n'}`).join(' ');
    const spans = split(body);
    expect(spans.length).toBeGreaterThan(5);
    spans.forEach(({ start, length }, n) => {
      expect(length).toBeLessThanOrEqual(1_200);
      const next = spans[n + 1];
      if (next) expect(next.start).toBeLessThanOrEqual(start + length); // không hở chữ nào
      if (next) expect(next.start).toBeGreaterThan(start);
      if (start) expect(body[start - 1]).toMatch(/\s/);
    });
    expect(spans.at(-1)!.start + spans.at(-1)!.length).toBe(body.length);
    expect(split('Trang ngắn')).toEqual([{ start: 0, length: 10 }]);
    expect(split('  \n ')).toEqual([]);
    // Chuỗi dài không có khoảng trắng, và ký tự chiếm hai đơn vị: vẫn phải xong, không cắt đôi ký tự.
    for (const odd of ['x'.repeat(5_000), '𝛼'.repeat(3_000)]) {
      const parts = split(odd);
      expect(parts.at(-1)!.start + parts.at(-1)!.length).toBe(odd.length);
      for (const { start, length } of parts) expect(() => encodeURIComponent(odd.slice(start, start + length))).not.toThrow();
    }
  });

  it('Trộn hai danh sách: có mặt ở cả hai thì đứng trước', () => {
    expect(fuse([['a', 'b', 'c'], ['d', 'b']])[0]).toBe('b');
    expect(fuse([[], []])).toEqual([]);
  });

  it('Kiểm trích dẫn: chỉ giữ câu có thật trong đúng đoạn đã gửi', () => {
    const sources = [
      { ref: 'S1', title: 'x', page: 1, text: 'Khoá chính xác định\n duy nhất mỗi bộ.' },
      { ref: 'S2', title: 'x', page: 2, text: 'Khoá ngoại tham chiếu tới bảng khác.' },
    ];
    const claim = (ref: string, quote: string) => ({ text: 'Một ý', citations: [{ ref, quote }] });
    const kept = (...claims: ReturnType<typeof claim>[]) => verify(claims, sources);
    expect(kept(claim('S1', 'khoá chính XÁC ĐỊNH duy nhất'))).toMatchObject({ claims: [{ text: 'Một ý' }], dropped: 0 });
    for (const [ref, quote] of [
      ['S9', 'Khoá chính xác định duy nhất'], // đoạn không có trong ngữ cảnh
      ['S2', 'Khoá chính xác định duy nhất'], // câu có thật nhưng ở trang khác
      ['S1', 'Khoá chính được phép trùng nhau'], // bịa
      ['S1', 'khoá'], ['S1', ''], // quá ngắn để chứng minh điều gì
    ] as const) expect(kept(claim(ref, quote)), `${ref} ${quote}`).toEqual({ claims: [], dropped: 1 });
    // Một trích dẫn đúng, một sai: giữ ý, bỏ trích dẫn sai.
    const mixed = verify([{ text: 'y', citations: [{ ref: 'S9', quote: 'Khoá chính xác định' }, { ref: 'S1', quote: 'Khoá chính xác định' }] }], sources);
    expect(mixed.claims[0]!.citations).toEqual([{ ref: 'S1', quote: 'Khoá chính xác định' }]);
  });

  it('Che email và dãy số dài, giữ năm và số thường', () => {
    expect(redact('Em là b21dccn001@sv.example.edu.vn, sđt 0912 345 678, mã 20210001')).toBe('Em là [đã ẩn] sđt [đã ẩn], mã [đã ẩn]');
    expect(redact('Kháng chiến 1945-1954 có 9 năm')).toBe('Kháng chiến 1945-1954 có 9 năm');
  });

  it('Không cấu hình thì không có nhà cung cấp; bản giả không bật được trên máy chủ thật', () => {
    expect(chooseProvider(undefined, true)).toBeNull();
    expect(chooseProvider('gia-lap', true)?.name).toContain('Bản giả');
    expect(() => chooseProvider('gia-lap', false)).toThrow('máy phát triển');
    expect(() => chooseProvider('khac', true)).toThrow('chưa được hỗ trợ');
  });
});

let admin: pg.Pool;
let app: NestFastifyApplication;
let idp: TestIdp;
let world: World;
let provider: Recorder;
let a: School;
let b: School;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  idp = await TestIdp.start({});
  [a, b] = [await createSchool(admin, 'aa'), await createSchool(admin, 'ab')];
  for (const { id } of [a, b]) {
    await admin.query(`INSERT INTO tenancy.integration (tenant_id, kind, config) VALUES ($1, 'oidc', $2)`,
      [id, { issuer: idp.issuer, web_client_id: 'web', admin_client_id: 'admin', code_claim: 'student_code' }]);
  }
  ({ app, provider } = await startApp());
  world = new World(admin, app);
  await world.turn(a, true);
  await world.turn(b, true);
}, 60_000);
afterAll(async () => {
  await world?.cleanUp(...[a, b].filter(Boolean));
  await app?.close();
  await Promise.all([idp?.stop(), admin?.end()]);
});
beforeEach(() => provider.forget());

type Person = Awaited<ReturnType<World['person']>>;
const ask = (school: School, question: string, who: Person, courseId?: string) =>
  world.in(school, () => app.get(Assistant, { strict: false }).ask(question, who, courseId ? { courseId } : {}));
const find = (school: School, question: string, who: Person | null, courseId?: string) =>
  world.in(school, () => app.get(Retriever, { strict: false }).search(question, who, courseId ? { courseId } : {}));
const QUESTION = 'Hệ thống tưới nhỏ giọt tiết kiệm nước';
/** Mỗi tài liệu cùng khớp câu hỏi, khác nhau ở mã bí mật, nên thấy mã nào trong ngữ cảnh là biết tài liệu nào đã lọt. */
const secret = (code: string) => [`Hệ thống tưới nhỏ giọt tiết kiệm nước cho cây trồng, theo tài liệu ${code}.`];

describe('Lọc quyền trước truy xuất', () => {
  it('Đoạn người dùng không đọc được không bao giờ vào ngữ cảnh gửi cho mô hình', async () => {
    const [mine, others, elsewhere] = [await world.course(a), await world.course(a), await world.course(b)];
    const student = await world.person(a, [mine.sectionId]);
    const here = [mine.courseId];
    await world.doc(a, here, 'Đọc được', secret('DOCDUOC'));
    await world.doc(a, here, 'Theo học phần', secret('THEOHOCPHAN'), { level: 'read_online', courseIds: here });

    // Có trong chỉ mục, nhưng người này không được đọc.
    const byPerson = [
      await world.doc(a, here, 'Nhóm khác', secret('NHOMKHAC'), { affiliations: ['lecturer'] }),
      await world.doc(a, here, 'Học phần khác', secret('HOCPHANKHAC'), { courseIds: [others.courseId] }),
      await world.doc(a, [others.courseId], 'Lớp khác', secret('LOPKHAC')),
    ];
    // Không được có trong chỉ mục với bất kỳ ai.
    const never = [
      await world.doc(a, here, 'Không cho AI', secret('KHONGCHOAI'), { allowAi: false, level: 'open' }),
      await world.doc(a, here, 'Đã đóng', secret('DADONG'), { level: 'closed' }),
      await world.doc(a, here, 'Mượn số', secret('MUONSO'), { level: 'controlled_loan' }),
      await world.doc(a, here, 'Tại chỗ', secret('TAICHO'), { onsiteOnly: true }),
      await world.doc(a, here, 'Embargo', secret('EMBARGO'), { embargo: '2099-01-01' }),
      await world.doc(a, here, 'Hết hạn', secret('HETHAN'), { valid: '[2020-01-01,2021-01-01)' }),
      await world.doc(a, here, 'Đã gỡ', secret('DAGO'), { visibility: 'withdrawn' }),
      await world.doc(a, here, 'Chưa công bố', secret('CHUACONGBO'), { visibility: 'staff' }),
      await world.doc(a, [], 'Không học phần nào', secret('KHONGHOCPHAN')),
    ];
    await world.doc(b, [elsewhere.courseId], 'Trường khác', secret('TRUONGKHAC'), { level: 'open' });
    await world.index(a);
    await world.index(b);

    const indexed = await world.indexed(a);
    for (const { fileId } of byPerson) expect(indexed).toContain(fileId);
    for (const { fileId } of never) expect(indexed).not.toContain(fileId);
    // Nội dung không được phép cũng chưa từng được gửi đi để tính vector.
    const embedded = provider.embedded.join('\n');
    for (const code of ['KHONGCHOAI', 'DADONG', 'MUONSO', 'TAICHO', 'EMBARGO', 'HETHAN', 'DAGO', 'CHUACONGBO', 'KHONGHOCPHAN']) expect(embedded).not.toContain(code);

    expect((await ask(a, QUESTION, student)).status).toBe('answered');
    expect([...provider.context().matchAll(/tài liệu ([A-Z]+)/g)].map(([, code]) => code).sort()).toEqual(['DOCDUOC', 'THEOHOCPHAN']);
  }, 60_000);

  it('Đổi quyền có hiệu lực ngay ở câu hỏi kế tiếp, dù chỉ mục chưa dọn', async () => {
    const { courseId, sectionId } = await world.course(a);
    const student = await world.person(a, [sectionId]);
    const doc = await world.doc(a, [courseId], 'Sẽ bị gỡ', secret('SEBIGO'));
    await world.index(a);
    const seen = async () => (await find(a, QUESTION, student)).length;
    expect(await seen()).toBe(1);
    for (const [change, undo] of [
      ['UPDATE access.licence SET allow_ai = false WHERE id = $1', 'UPDATE access.licence SET allow_ai = true WHERE id = $1'],
      [`UPDATE access.licence SET valid = '[2020-01-01,2021-01-01)' WHERE id = $1`, `UPDATE access.licence SET valid = '[2020-01-01,2099-01-01)' WHERE id = $1`],
    ] as const) {
      await admin.query(change, [doc.licenceId]);
      expect(await seen(), change).toBe(0);
      expect(await world.indexed(a)).toContain(doc.fileId); // chỉ mục còn cũ, và không sao
      await admin.query(undo, [doc.licenceId]);
      expect(await seen()).toBe(1);
    }
    await admin.query('DELETE FROM course.enrolment WHERE person_id = $1', [student.person.id]);
    expect(await seen()).toBe(0);
  }, 30_000);

  it('Chỉ mục bị sửa để trỏ sang tài liệu cấm: chữ vẫn không ra', async () => {
    const { courseId, sectionId } = await world.course(a);
    const student = await world.person(a, [sectionId]);
    const good = await world.doc(a, [courseId], 'Được phép', secret('DUOCPHEP'));
    const bad = await world.doc(a, [courseId], 'Cấm', secret('CAM'), { affiliations: ['lecturer'] });
    await world.index(a);
    // Đoạn của tài liệu cấm giả danh tệp được phép ngay trong OpenSearch.
    const badChunk = await world.one('SELECT id FROM assistant.chunk WHERE file_id = $1', bad.fileId);
    const embedding = await world.one<number[]>('SELECT embedding FROM assistant.chunk WHERE id = $1', badChunk);
    const put = await opensearch('PUT', `/${a.slug}-chunks/_doc/${badChunk}?refresh=true`, { objectId: good.objectId, fileId: good.fileId, body: QUESTION, embedding });
    expect(put.status).toBeLessThan(300);
    expect((await find(a, QUESTION, student)).map(({ objectId }) => objectId)).toEqual([good.objectId]);
  }, 30_000);

  it('Tài liệu cấm khớp hơn và nhiều hơn cũng không đẩy tài liệu được phép ra khỏi kết quả', async () => {
    const { courseId, sectionId } = await world.course(a);
    const student = await world.person(a, [sectionId]);
    const good = await world.doc(a, [courseId], 'Được phép', ['Nên tiết kiệm điện.']); // chỉ truy vấn vector mới thấy
    await world.doc(a, [courseId], 'Cấm', Array.from({ length: 80 }, () => QUESTION), { affiliations: ['lecturer'] });
    await world.index(a);
    expect((await find(a, QUESTION, student)).map(({ objectId }) => objectId)).toEqual([good.objectId]);
  }, 30_000);

  it('Luận văn đang duyệt không vào chỉ mục, kể cả khi người hỏi là người hướng dẫn', async () => {
    const { courseId, sectionId } = await world.course(a);
    const advisor = await world.person(a, [sectionId], 'lecturer');
    const author = await world.person(a, [sectionId]);
    const collection = await world.one(`INSERT INTO catalog.collection (tenant_id, code, name) VALUES ($1, 'lvai', '{"vi":"x"}') RETURNING id`, a.id);
    for (const [state, visibility] of [['advisor_review', 'staff'], ['library_review', 'staff'], ['advisor_review', 'public']] as const) {
      const doc = await world.doc(a, [courseId], `Luận văn ${state}`, secret('DANGDUYET'), { visibility });
      await admin.query(`INSERT INTO repository.submission (tenant_id, submitter_id, advisor_id, instance_id, collection_id, metadata, state, licence_agreed_at, submitted_at)
        VALUES ($1, $2, $3, $4, $5, '{}', $6, now(), now())`, [a.id, author.person.id, advisor.person.id, doc.instanceId, collection, state]);
      await world.index(a);
      expect(await world.indexed(a)).not.toContain(doc.fileId);
      // Người duyệt đọc thử được trong trình đọc cũng không có nghĩa là được đưa vào trợ lý.
      if (visibility === 'staff') {
        const usable = await world.in(a, () => app.get(Database).transaction((tx) => readableBy(tx, advisor.person.id, [doc.instanceId])));
        expect([...usable], state).toEqual([]);
      }
    }
    expect(provider.embedded.join('\n')).not.toContain('DANGDUYET');
    expect(await find(a, QUESTION, advisor)).toEqual([]);
  }, 30_000);

  it('Chỉ tìm trong học phần được hỏi; khách và người ngoài lớp không có gì', async () => {
    const [one, two] = [await world.course(a), await world.course(a)];
    const student = await world.person(a, [one.sectionId, two.sectionId]);
    const first = await world.doc(a, [one.courseId], 'Học phần một', secret('MOT'));
    const second = await world.doc(a, [two.courseId], 'Học phần hai', secret('HAI'));
    await world.index(a);
    const objects = async (who: Person | null, course?: string) => (await find(a, QUESTION, who, course)).map(({ objectId }) => objectId).sort();
    expect(await objects(student)).toEqual([first.objectId, second.objectId].sort());
    expect(await objects(student, one.courseId)).toEqual([first.objectId]);
    expect(await objects(await world.person(a, []), one.courseId)).toEqual([]);
    expect(await objects(null)).toEqual([]);
    // Người của trường A hỏi trên tên miền trường B.
    expect((await find(b, QUESTION, student))).toEqual([]);
  }, 30_000);
});

describe('Chỉ mục', () => {
  it('Tắt allow_ai, thay phiên bản, kết thúc lớp: việc nền dọn khỏi PostgreSQL và OpenSearch', async () => {
    const { courseId, sectionId } = await world.course(a);
    const student = await world.person(a, [sectionId]);
    const doc = await world.doc(a, [courseId], 'Có hai bản', secret('BANCU'));
    await world.index(a);
    const second = await world.version(a, doc.objectId, 2, secret('BANMOI'));
    await world.index(a);
    expect(await world.indexed(a)).toEqual(expect.arrayContaining([second]));
    expect(await world.indexed(a)).not.toContain(doc.fileId);
    expect((await find(a, QUESTION, student)).map(({ text }) => text)).toEqual(secret('BANMOI'));

    // Vector đã có thì không tính lại.
    provider.forget();
    await world.index(a);
    expect(provider.embedded).toEqual([]);

    await world.turn(a, false); // đã tắt trợ lý thì vẫn phải dọn
    await admin.query('UPDATE access.licence SET allow_ai = false WHERE id = $1', [doc.licenceId]);
    await world.index(a);
    expect(await world.indexed(a)).not.toContain(second);
    expect(await world.one('SELECT count(*)::int FROM assistant.chunk WHERE digital_object_id = $1', doc.objectId)).toBe(0);

    // Đang tắt: không gửi gì đi để tính vector.
    await admin.query('UPDATE access.licence SET allow_ai = true WHERE id = $1', [doc.licenceId]);
    await world.index(a);
    expect(provider.embedded).toEqual([]);
    await world.turn(a, true);
    await world.index(a);
    expect(await world.indexed(a)).toContain(second);
    await admin.query('UPDATE course.section SET valid = daterange(current_date - 30, current_date - 1) WHERE id = $1', [sectionId]);
    await world.index(a);
    expect(await world.indexed(a)).not.toContain(second);
  }, 60_000);

  it('Mất chỉ mục OpenSearch: dựng lại từ vector trong PostgreSQL, không tính lại', async () => {
    const { courseId, sectionId } = await world.course(a);
    const student = await world.person(a, [sectionId]);
    await world.doc(a, [courseId], 'Dài', [Array.from({ length: 300 }, (_, n) => `Câu ${n} về hệ thống tưới nhỏ giọt tiết kiệm nước.`).join(' '), 'Trang hai']);
    await world.index(a);
    const before = (await find(a, QUESTION, student)).length;
    expect(before).toBe(8);
    await world.cleanUp(a);
    expect(await find(a, QUESTION, student)).toEqual([]); // không báo lỗi trong lúc chưa có
    provider.forget();
    await world.index(a);
    expect(provider.embedded).toEqual([]);
    expect((await find(a, QUESTION, student)).length).toBe(before);
  }, 60_000);

  it('Nhà cung cấp hỏng: ghi lý do, hẹn thử lại, không ghi nội dung tài liệu', async () => {
    const { courseId } = await world.course(a);
    const doc = await world.doc(a, [courseId], 'Hỏng', secret('NOIDUNGKIN'));
    provider.failEmbedding = new Error('lỗi kèm NOIDUNGKIN');
    await world.index(a);
    const state = () => admin.query('SELECT problem, attempts, embedded_at, next_at > now() AS later FROM assistant.document WHERE digital_object_id = $1', [doc.objectId]).then(({ rows }) => rows[0]);
    expect(await state()).toMatchObject({ problem: 'Lỗi khi tính vector (Error)', attempts: 1, embedded_at: null, later: true });
    provider.failEmbedding = null;
    await world.index(a);
    expect((await state()).embedded_at).toBeNull(); // chưa tới giờ hẹn
    await admin.query('UPDATE assistant.document SET next_at = now() WHERE digital_object_id = $1', [doc.objectId]);
    await world.index(a);
    expect(await state()).toMatchObject({ problem: null, embedded_at: expect.any(Date) });
  }, 30_000);
});

describe('Trả lời', () => {
  let student: Person;
  let course: string;
  beforeAll(async () => {
    const { courseId, sectionId } = await world.course(b);
    course = courseId;
    student = await world.person(b, [sectionId]);
    await world.doc(b, [courseId], 'Giáo trình tưới', ['Lời nói đầu của giáo trình.', ...secret('TRANGHAI')]);
    await world.index(b);
  }, 30_000);

  it('Trích dẫn đến đúng trang, câu trích là nguyên văn', async () => {
    const answer = await ask(b, QUESTION, student, course);
    expect(answer).toMatchObject({ status: 'answered', claims: [{ citations: [{ title: 'Giáo trình tưới', label: 'Toàn văn', page: 2, quote: secret('TRANGHAI')[0] }] }] });
  });

  it('Không có nguồn thì nói không biết, và không gọi mô hình', async () => {
    expect(await ask(b, 'Thủ đô nước Pháp ở đâu', student)).toEqual({ status: 'unknown' });
    expect(provider.requests).toEqual([]);
  });

  it('Mô hình bịa trích dẫn hoặc không trích dẫn: nói không biết', async () => {
    for (const citations of [[], [{ ref: 'S1', quote: 'một câu không hề có trong tài liệu' }], [{ ref: 'S99', quote: QUESTION }]]) {
      provider.reply = async () => ({ claims: [{ text: 'Tin tôi đi', citations }], cost: 1 });
      expect(await ask(b, QUESTION, student)).toEqual({ status: 'unknown' });
    }
  });

  it('Nhà cung cấp không nhận thông tin người hỏi; sự kiện không có nội dung', async () => {
    await admin.query(`DELETE FROM platform.outbox WHERE tenant_id = $1 AND type LIKE '%assistant%'`, [b.id]);
    await ask(b, `${QUESTION} em là sv01@truong.example 0912345678`, student);
    const sent = JSON.stringify([provider.questions, provider.requests]);
    for (const hidden of [student.person.id, student.sub, b.slug, 'sv01@', '0912345678']) expect(sent).not.toContain(hidden);
    const { rows } = await admin.query(`SELECT subject, data FROM platform.outbox WHERE tenant_id = $1 AND type = 'vn.edu.unilib.assistant.answered.v1'`, [b.id]);
    expect(rows).toEqual([{ subject: 'assistant/answers', data: { outcome: expect.any(String), citations: expect.any(Number), dropped: 0, cost: expect.any(Number) } }]);
  });

  it('Trường bật "Dữ liệu của tôi": chưa đồng ý gửi câu hỏi cho nhà cung cấp AI thì từ chối, đồng ý rồi mới hỏi', async () => {
    await admin.query(`INSERT INTO platform.feature (tenant_id, key, enabled) VALUES ($1, 'privacy_requests', true)`, [b.id]);
    try {
      expect(await ask(b, QUESTION, student)).toEqual({ status: 'refused', reason: 'consent' });
      await admin.query(
        `INSERT INTO privacy.consent_event (tenant_id, person_id, purpose, granted, version, channel) VALUES ($1, $2, 'ai', true, 'v1', 'web')`, [b.id, student.person!.id]);
      expect((await ask(b, QUESTION, student)).status).toBe('answered');
    } finally {
      await admin.query(`DELETE FROM platform.feature WHERE tenant_id = $1 AND key = 'privacy_requests'`, [b.id]);
    }
  });

  it('Tắt cờ thì từ chối, không gọi gì ra ngoài', async () => {
    await world.turn(b, false);
    expect(await ask(b, QUESTION, student)).toEqual({ status: 'refused', reason: 'off' });
    await expect(find(b, QUESTION, student)).rejects.toThrow('chưa được bật');
    expect([provider.questions, provider.requests]).toEqual([[], []]);
    await world.turn(b, true);
  });

  it('Câu hỏi trống hoặc quá dài bị từ chối', async () => {
    for (const bad of ['', ' a ', 'x'.repeat(501)]) await expect(ask(b, bad, student)).rejects.toThrow('ký tự');
  });
});

describe('Hạn mức', () => {
  let school: School;
  let one: Person;
  let two: Person;
  const budget = () => app.get(Budget, { strict: false });
  const limits = (person: number, all: number, index = 1_000_000) => admin.query(`
    INSERT INTO assistant.budget (tenant_id, person_daily, school_daily, index_daily) VALUES ($1, $2, $3, $4)
    ON CONFLICT (tenant_id) DO UPDATE SET person_daily = EXCLUDED.person_daily, school_daily = EXCLUDED.school_daily, index_daily = EXCLUDED.index_daily`, [school.id, person, all, index]);
  const spend = (who: Person, ceiling: number, cost: number) => world.in(school, () => budget().run({ personId: who.person.id }, ceiling, async () => ({ value: null, cost })));
  const spent = () => world.in(school, () => budget().today());

  beforeAll(async () => {
    school = await createSchool(admin, 'ac');
    const { courseId, sectionId } = await world.course(school);
    [one, two] = [await world.person(school, [sectionId]), await world.person(school, [sectionId])];
    await world.turn(school, true);
    await world.doc(school, [courseId], 'Tài liệu', secret('HANMUC'));
    await world.index(school);
  }, 30_000);
  afterAll(() => world.cleanUp(school));
  beforeEach(async () => {
    for (const table of ['spend_day', 'spend_person', 'budget']) await admin.query(`DELETE FROM assistant.${table} WHERE tenant_id = $1`, [school.id]);
  });

  it('Hết hạn mức thì từ chối rõ, theo người rồi theo trường, không gọi nhà cung cấp', async () => {
    await limits(100, 150);
    await spend(one, 100, 100);
    expect(await ask(school, QUESTION, one)).toEqual({ status: 'refused', reason: 'person_budget' });
    expect(await world.in(school, () => budget().check(one.person.id))).toEqual({ ok: false, reason: 'person_budget' });
    expect((await ask(school, QUESTION, two)).status).toBe('answered'); // người khác vẫn hỏi được
    await limits(100, 100);
    provider.forget();
    expect(await ask(school, QUESTION, two)).toEqual({ status: 'refused', reason: 'school_budget' });
    expect(await world.in(school, () => budget().check(two.person.id))).toEqual({ ok: false, reason: 'school_budget' });
    expect([provider.questions, provider.requests]).toEqual([[], []]);
  });

  it('Nhiều lời gọi cùng lúc không vượt được hạn mức', async () => {
    await limits(50, 1_000);
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => spend(one, 10, 10)));
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(5);
    for (const result of results) if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(BudgetExceeded);
    expect((await spent()).question).toBe(50);
  });

  it('Trả lại phần giữ trước không dùng tới; gọi hỏng thì trả lại hết', async () => {
    await limits(100, 100);
    await spend(one, 80, 0.25);
    expect((await spent()).question).toBeCloseTo(0.25);
    await expect(world.in(school, () => budget().run({ personId: one.person.id }, 50, async () => { throw new Error('hỏng'); }))).rejects.toThrow('hỏng');
    expect((await spent()).question).toBeCloseTo(0.25);
    await spend(one, 30, Number.NaN); // không báo giá thì tính mức cao nhất
    expect((await spent()).question).toBeCloseTo(30.25);
  });

  it('Hết ngân sách lập chỉ mục: dừng tới ngày mai, hỏi đáp vẫn chạy', async () => {
    await limits(1_000, 1_000, 0);
    const { courseId } = await world.course(school);
    const doc = await world.doc(school, [courseId], 'Chờ mai', secret('CHOMAI'));
    await world.index(school);
    const { rows: [row] } = await admin.query(`SELECT problem, attempts, next_at = ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh' AS tomorrow
      FROM assistant.document WHERE digital_object_id = $1`, [doc.objectId]);
    expect(row).toEqual({ problem: 'Hết hạn mức lập chỉ mục trong ngày', attempts: 0, tomorrow: true });
    expect(provider.embedded).toEqual([]);
    expect((await ask(school, QUESTION, one)).status).toBe('answered');
  }, 30_000);

  it('Chỉ người quản lý trợ lý AI xem và sửa được hạn mức; có nhật ký; không thấy ai hỏi', async () => {
    const token = async (role: string | null) => {
      const who = await world.person(b, []);
      if (role) await admin.query('INSERT INTO iam.role_grant (tenant_id, person_id, role) VALUES ($1, $2, $3)', [b.id, who.person.id, role]);
      return idp.accessToken(who.sub, 'admin');
    };
    const call = async (method: 'GET' | 'PUT', as: string, payload?: object) => {
      const reply = await app.inject({ method, url: '/v1/assistant/settings', headers: { host: b.host, authorization: `Bearer ${as}` }, ...(payload && { payload }) });
      return { status: reply.statusCode, body: reply.json() };
    };
    const [manager, outsider] = [await token('assistant_admin'), await token('cataloger')];
    expect((await call('GET', outsider)).status).toBe(403);
    expect((await call('GET', manager)).body).toEqual({
      enabled: true, provider: expect.stringContaining('Bản giả'), searchReady: true, limits: { personDaily: 2_000, schoolDaily: 200_000, indexDaily: 200_000 },
      spentToday: { question: expect.any(Number), index: expect.any(Number) }, documents: { eligible: 2, indexed: 2, failing: 0 },
    });
    const next = { personDaily: 500, schoolDaily: 9_000, indexDaily: 0 };
    expect(await call('PUT', manager, next)).toMatchObject({ status: 200, body: next });
    expect((await call('GET', manager)).body.limits).toEqual(next);
    for (const bad of [{ ...next, personDaily: -1 }, { ...next, schoolDaily: 1.5 }, { personDaily: 1 }, {}]) expect((await call('PUT', manager, bad)).status).toBeGreaterThanOrEqual(400);
    expect(await world.one(`SELECT count(*)::int FROM platform.audit_log WHERE tenant_id = $1 AND action = 'assistant.budget.updated'`, b.id)).toBe(1);
  });
});
