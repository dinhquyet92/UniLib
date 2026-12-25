import { ForbiddenException } from '@nestjs/common';
import type { Database } from '../../../database/database.js';
import { sql } from '../../../database/sql.js';
import { today } from '../../access/public.js';
import { audit } from '../../catalog/public.js';

export interface MyCourse {
  readonly id: string;
  readonly code: string;
  readonly title: Record<string, string>;
  /** Người này dạy (hoặc trợ giảng) một lớp đang mở của học phần. */
  readonly teaching: boolean;
  readonly off: boolean;
}

/** Học phần của người hỏi và công tắc hỏi đáp AI của giảng viên (docs/dac-ta/assistant-ung-dung.md, mục 4). */
export class AssistantCourses {
  constructor(private readonly db: Database) {}

  of(personId: string): Promise<MyCourse[]> {
    return this.db.transaction((tx) => tx.query<MyCourse & Record<string, unknown>>(sql`
      SELECT c.id, c.code, c.title, bool_or(e.role <> 'student') AS teaching, f.course_id IS NOT NULL AS off
        FROM course.enrolment e
        JOIN course.section s ON (s.tenant_id, s.id) = (e.tenant_id, e.section_id) AND s.valid @> ${today()}::date
        JOIN course.course c ON (c.tenant_id, c.id) = (s.tenant_id, s.course_id)
        LEFT JOIN assistant.course_off f ON (f.tenant_id, f.course_id) = (c.tenant_id, c.id)
       WHERE e.person_id = ${personId}
       GROUP BY c.tenant_id, c.id, f.course_id ORDER BY c.code`));
  }

  /** Chỉ người đang dạy học phần đó, không vai trò quản trị nào thay được. */
  async set(courseId: string, enabled: boolean, personId: string): Promise<{ id: string; off: boolean }> {
    await this.db.transaction(async (tx) => {
      const [teaching] = await tx.query(sql`
        SELECT 1 AS ok FROM course.enrolment e
          JOIN course.section s ON (s.tenant_id, s.id) = (e.tenant_id, e.section_id) AND s.valid @> ${today()}::date
         WHERE e.person_id = ${personId} AND s.course_id = ${courseId} AND e.role <> 'student' LIMIT 1`);
      if (!teaching) throw new ForbiddenException('Chỉ giảng viên đang dạy học phần này mới tắt, bật được trợ lý AI.');
      const changed = enabled
        ? await tx.query(sql`DELETE FROM assistant.course_off WHERE course_id = ${courseId} RETURNING 1 AS ok`)
        : await tx.query(sql`
            INSERT INTO assistant.course_off (course_id, off_by) VALUES (${courseId}, ${personId})
            ON CONFLICT (tenant_id, course_id) DO NOTHING RETURNING 1 AS ok`);
      if (changed.length) await audit(tx, personId, 'assistant.course.toggled', courseId, { enabled });
    });
    return { id: courseId, off: !enabled };
  }
}
