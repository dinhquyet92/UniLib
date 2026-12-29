import { Body, Controller, Get, HttpCode, Inject, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { MANAGER } from './submissions.js';

export type Degree = 'bachelor' | 'master' | 'doctor';
export interface SubmissionTarget {
  readonly id: string;
  readonly label: string;
  readonly degree: Degree;
  readonly collectionId: string;
  readonly open: boolean;
  /** Bản nộp phải qua người duyệt của khoa trước khi tới thư viện (docs/dac-ta/phap-ly-vn.md, mục 3.6). */
  readonly unitReview: boolean;
}
export interface TargetsView {
  readonly targets: SubmissionTarget[];
  readonly collections: { readonly id: string; readonly name: string }[];
}

const DEGREES: readonly string[] = ['bachelor', 'master', 'doctor'];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Loại nhận nộp (docs/13, mục 13.3): sinh viên chọn loại nào thì bản công bố vào bộ sưu tập của loại đó. */
@Injectable()
export class SubmissionTargets {
  constructor(@Inject(Database) private readonly db: Database) {}

  list(): Promise<TargetsView> {
    return this.db.transaction((tx) => this.read(tx));
  }

  create(body: Record<string, unknown>, user: Principal): Promise<TargetsView> {
    const actor = actorOf(user);
    const fields = parse(body);
    return this.db.transaction(async (tx) => {
      await collectionExists(tx, fields.collectionId);
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO repository.submission_target (collection_id, degree, label, open, unit_review)
        VALUES (${fields.collectionId}, ${fields.degree}, ${JSON.stringify({ vi: fields.label })}, ${fields.open}, ${fields.unitReview ?? false})
        RETURNING id`);
      await audit(tx, actor, 'repository.submission_target.create', `submission_target:${row!.id}`, fields);
      return this.read(tx);
    });
  }

  /** Đổi bộ sưu tập không chuyển bản nộp đã tạo: mỗi bản nộp giữ bộ sưu tập lúc tạo. Không xoá, chỉ đóng. */
  update(id: string, body: Record<string, unknown>, user: Principal): Promise<TargetsView> {
    const actor = actorOf(user);
    const fields = parse(body);
    return this.db.transaction(async (tx) => {
      await collectionExists(tx, fields.collectionId);
      // Giữ nguyên nhãn ở ngôn ngữ khác nếu đã khai bằng SQL.
      const [row] = await tx.query(sql`
        UPDATE repository.submission_target
           SET collection_id = ${fields.collectionId}, degree = ${fields.degree}, open = ${fields.open},
               unit_review = coalesce(${fields.unitReview ?? null}::boolean, unit_review),
               label = label || ${JSON.stringify({ vi: fields.label })}::jsonb
         WHERE id = ${id} RETURNING id`);
      if (!row) throw new NotFoundException();
      await audit(tx, actor, 'repository.submission_target.update', `submission_target:${id}`, fields);
      return this.read(tx);
    });
  }

  private async read(tx: Tx): Promise<TargetsView> {
    const targets = await tx.query<SubmissionTarget & Record<string, unknown>>(sql`
      SELECT id, coalesce(label->>'vi', label->>'en') AS label, degree, collection_id AS "collectionId", open, unit_review AS "unitReview"
        FROM repository.submission_target ORDER BY degree, label->>'vi', id`);
    const collections = await tx.query<{ id: string; name: string }>(sql`
      SELECT id, coalesce(name->>'vi', name->>'en', code) AS name FROM catalog.collection ORDER BY 2, 1`);
    return { targets, collections };
  }
}

async function collectionExists(tx: Tx, id: string): Promise<void> {
  const [found] = await tx.query(sql`SELECT 1 FROM catalog.collection WHERE id = ${id}`);
  if (!found) throw invalid({ collectionId: 'Bộ sưu tập này không còn' });
}

function parse(body: Record<string, unknown>) {
  const errors: Record<string, string> = {};
  const label = typeof body.label === 'string' ? body.label.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  if (!label || label.length > 200 || /[\u0000<>]/.test(label)) errors.label = 'Hãy nhập tên loại, tối đa 200 ký tự';
  if (typeof body.degree !== 'string' || !DEGREES.includes(body.degree)) errors.degree = 'Hãy chọn bậc';
  if (typeof body.collectionId !== 'string' || !UUID.test(body.collectionId)) errors.collectionId = 'Hãy chọn bộ sưu tập';
  if (typeof body.open !== 'boolean') errors.open = 'Thiếu trạng thái đang nhận hay đã đóng';
  // Thiếu: giữ như cũ, loại mới thì tắt.
  if (body.unitReview !== undefined && typeof body.unitReview !== 'boolean') errors.unitReview = 'Hãy chọn có qua khoa duyệt hay không';
  if (Object.keys(errors).length) throw invalid(errors);
  return { label, degree: body.degree as Degree, collectionId: body.collectionId as string, open: body.open as boolean, unitReview: body.unitReview as boolean | undefined };
}

@Controller('v1/repository/submission-targets')
@Access({ roles: [MANAGER] })
export class SubmissionTargetsController {
  constructor(@Inject(SubmissionTargets) private readonly targets: SubmissionTargets) {}

  @Get()
  list() {
    return this.targets.list();
  }

  @Post('new')
  @HttpCode(200)
  create(@Body() body: Record<string, unknown> | undefined, @CurrentUser() user: Principal) {
    return this.targets.create(body ?? {}, user);
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Record<string, unknown> | undefined, @CurrentUser() user: Principal) {
    return this.targets.update(id, body ?? {}, user);
  }
}
