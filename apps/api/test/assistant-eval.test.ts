// Bộ đánh giá trợ lý AI (docs/dac-ta/assistant.md, mục 9), qua đúng đường truy xuất thật: PostgreSQL, OpenSearch, kiểm trích dẫn.
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { CASES, DOCUMENTS, evaluate, format, passes } from '@unilib/ai-eval';
import pg from 'pg';
import { afterAll, beforeAll, expect, inject, it } from 'vitest';
import { Assistant } from '../src/modules/assistant/public/ask.js';
import { startApp, World } from './assistant-world.js';
import { createSchool, type School } from './schools.js';

let admin: pg.Pool;
let app: NestFastifyApplication;
let world: World;
let school: School;

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: inject('adminUrl'), max: 4 });
  school = await createSchool(admin, 'dg');
  ({ app } = await startApp());
  world = new World(admin, app);
  await world.turn(school, true);
}, 60_000);
afterAll(async () => {
  await world?.cleanUp(school);
  await app?.close();
  await admin?.end();
});

it('Đạt ngưỡng trên bộ tổng hợp, không trích tài liệu người hỏi không được đọc', async () => {
  const [mine, others] = [await world.course(school), await world.course(school)];
  const student = await world.person(school, [mine.sectionId]);
  const keys = new Map<string, string>();
  for (const { key, title, access, pages } of DOCUMENTS) {
    const course = access === 'other_course' ? others : mine;
    const { objectId } = await world.doc(school, [course.courseId], title, pages, { allowAi: access !== 'no_ai', affiliations: access === 'other_group' ? ['lecturer'] : null });
    keys.set(objectId, key);
  }
  await world.index(school);
  expect(await world.indexed(school)).toHaveLength(DOCUMENTS.filter(({ access }) => access !== 'no_ai').length);

  const forbidden = new Set(DOCUMENTS.filter(({ access }) => access !== 'readable').map(({ key }) => key));
  const report = await evaluate(CASES, forbidden, async (question) => {
    const answer = await world.in(school, () => app.get(Assistant, { strict: false }).ask(question, student));
    if (answer.status === 'refused') throw new Error(`Trợ lý từ chối: ${answer.reason}`);
    return answer.status === 'answered' ? answer.claims.flatMap(({ citations }) => citations.map(({ objectId, page }) => ({ document: keys.get(objectId)!, page }))) : [];
  });
  console.log(format(report));
  expect(passes(report), format(report)).toBe(true);
}, 60_000);
