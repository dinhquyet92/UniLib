/** Lịch nghỉ của cơ sở: lùi hạn trả, hạn lấy sách qua ngày đóng cửa (docs/dac-ta/circulation-nang-cao.md). */
import { Body, Controller, ForbiddenException, Get, HttpCode, Inject, Injectable, Post, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';

/** Tìm ngày mở cửa tối đa chừng này ngày về sau; một đợt nhập cũng không dài hơn thế. */
const HORIZON = 400;

/** 23:59:59 giờ cơ sở của ngày mở cửa đầu tiên, tính từ `days` ngày sau hôm nay. */
export async function dueAt(tx: Tx, libraryId: string, days: number): Promise<string> {
  const [row] = await tx.query<{ at: Date }>(sql`
    SELECT (d + interval '1 day') AT TIME ZONE l.timezone - interval '1 second' AS at
      FROM iam.library l
     CROSS JOIN LATERAL generate_series(
             date_trunc('day', now() AT TIME ZONE l.timezone) + make_interval(days => ${days}::int),
             date_trunc('day', now() AT TIME ZONE l.timezone) + make_interval(days => ${days}::int + ${HORIZON}::int),
             interval '1 day') d
     WHERE l.id = ${libraryId}
       AND NOT EXISTS (SELECT FROM circulation.calendar c WHERE c.library_id = l.id AND c.day = d::date)
     ORDER BY d LIMIT 1`);
  if (!row) throw invalid({ libraryId: 'Không có cơ sở này, hoặc lịch nghỉ kín hơn một năm' });
  return new Date(row.at).toISOString();
}

/** Số ngày mở cửa đã trễ của một lượt vừa đóng. Ngày cơ sở nghỉ thì bạn đọc không trả được nên không tính. */
export async function lateDays(tx: Tx, loanId: string): Promise<number> {
  const [row] = await tx.query<{ n: number }>(sql`
    SELECT count(d)::int AS n
      FROM circulation.loan o JOIN iam.library l ON (l.tenant_id, l.id) = (o.tenant_id, o.library_id)
     CROSS JOIN LATERAL generate_series(
             date_trunc('day', o.due_at AT TIME ZONE l.timezone) + interval '1 day',
             date_trunc('day', o.returned_at AT TIME ZONE l.timezone), interval '1 day') d
     WHERE o.id = ${loanId}
       AND NOT EXISTS (SELECT FROM circulation.calendar c WHERE c.library_id = o.library_id AND c.day = d::date)`);
  return row!.n;
}

@Injectable()
export class LibraryCalendar {
  constructor(@Inject(Database) private readonly db: Database) {}

  /** Ngày nghỉ của một cơ sở, từ 30 ngày trước trở đi. */
  list(libraryId: string) {
    return this.db.transaction((tx) => tx.query<{ day: string; note: string | null }>(sql`
      SELECT to_char(day, 'YYYY-MM-DD') AS day, note FROM circulation.calendar
       WHERE library_id = ${libraryId} AND day >= current_date - 30 ORDER BY day LIMIT 1000`));
  }

  /**
   * Đóng cửa từ `from` tới `to` (có thể chỉ một số thứ trong tuần, 0 là Chủ nhật), ở một cơ sở hoặc mọi cơ sở. Lượt đang mượn
   * và sách đang giữ chờ lấy có hạn rơi vào ngày nghỉ thì lùi sang ngày mở cửa kế tiếp.
   */
  close(body: Record<string, unknown>, user: Principal) {
    const { libraryId, from, to, weekdays } = range(body, user);
    const note = typeof body.note === 'string' ? body.note.normalize('NFC').trim().slice(0, 200) || null : null;
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const added = await tx.query(sql`
        INSERT INTO circulation.calendar (library_id, day, note)
        SELECT l.id, d::date, ${note} FROM iam.library l
         CROSS JOIN generate_series(${from}::date::timestamp, ${to}::date::timestamp, interval '1 day') d
         WHERE (${libraryId}::uuid IS NULL OR l.id = ${libraryId}) AND extract(dow FROM d)::int = ANY (${weekdays}::int[])
        ON CONFLICT (tenant_id, library_id, day) DO UPDATE SET note = excluded.note
        RETURNING 1`);
      const loans = await tx.query(sql`
        UPDATE circulation.loan o SET due_at = (
            SELECT (d + interval '1 day') AT TIME ZONE l.timezone - interval '1 second'
              FROM generate_series(date_trunc('day', o.due_at AT TIME ZONE l.timezone),
                                   date_trunc('day', o.due_at AT TIME ZONE l.timezone) + make_interval(days => ${HORIZON}::int),
                                   interval '1 day') d
             WHERE NOT EXISTS (SELECT FROM circulation.calendar c WHERE c.library_id = o.library_id AND c.day = d::date)
             ORDER BY d LIMIT 1)
          FROM iam.library l
         WHERE (l.tenant_id, l.id) = (o.tenant_id, o.library_id) AND o.returned_at IS NULL
           AND EXISTS (SELECT FROM circulation.calendar c
                        WHERE c.library_id = o.library_id AND c.day = (o.due_at AT TIME ZONE l.timezone)::date
                          AND c.day BETWEEN ${from}::date AND ${to}::date)
        RETURNING 1`);
      await tx.query(sql`
        UPDATE circulation.hold h SET pickup_until = (
            SELECT (d + interval '1 day') AT TIME ZONE l.timezone - interval '1 second'
              FROM generate_series(date_trunc('day', h.pickup_until AT TIME ZONE l.timezone),
                                   date_trunc('day', h.pickup_until AT TIME ZONE l.timezone) + make_interval(days => ${HORIZON}::int),
                                   interval '1 day') d
             WHERE NOT EXISTS (SELECT FROM circulation.calendar c WHERE c.library_id = h.pickup_library AND c.day = d::date)
             ORDER BY d LIMIT 1)
          FROM iam.library l
         WHERE (l.tenant_id, l.id) = (h.tenant_id, h.pickup_library) AND h.state = 'ready'
           AND EXISTS (SELECT FROM circulation.calendar c
                        WHERE c.library_id = h.pickup_library AND c.day = (h.pickup_until AT TIME ZONE l.timezone)::date
                          AND c.day BETWEEN ${from}::date AND ${to}::date)`);
      await audit(tx, actor, 'circulation.calendar.close', 'circulation.calendar', { libraryId, from, to, weekdays, note });
      return { days: added.length, movedLoans: loans.length };
    });
  }

  /** Bỏ ngày nghỉ. Hạn đã lùi thì giữ nguyên, không kéo lại. */
  reopen(body: Record<string, unknown>, user: Principal) {
    const { libraryId, from, to } = range(body, user);
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const removed = await tx.query(sql`
        DELETE FROM circulation.calendar
         WHERE (${libraryId}::uuid IS NULL OR library_id = ${libraryId}) AND day BETWEEN ${from}::date AND ${to}::date RETURNING 1`);
      await audit(tx, actor, 'circulation.calendar.reopen', 'circulation.calendar', { libraryId, from, to });
      return { days: removed.length };
    });
  }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

function range(body: Record<string, unknown>, user: Principal) {
  if (!user.roles.some(({ role }) => role === 'circulation_manager')) throw new ForbiddenException('Chỉ quản lý mượn trả sửa được lịch nghỉ');
  const errors: Record<string, string> = {};
  const date = (key: 'from' | 'to') => {
    const value = body[key];
    const ok = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toJSON()?.startsWith(value);
    if (!ok) errors[key] = 'Hãy chọn ngày';
    return value as string;
  };
  const from = date('from');
  const to = body.to === undefined || body.to === '' ? from : date('to');
  if (!errors.from && !errors.to && (to < from || Date.parse(to) - Date.parse(from) > HORIZON * 86_400_000)) errors.to = `Từ ngày đầu tới ${HORIZON} ngày sau`;
  const libraryId = body.libraryId ?? null;
  if (libraryId !== null && !(typeof libraryId === 'string' && UUID.test(libraryId))) errors.libraryId = 'Hãy chọn cơ sở';
  const weekdays = body.weekdays ?? EVERY_DAY;
  if (!Array.isArray(weekdays) || !weekdays.length || !weekdays.every((n) => EVERY_DAY.includes(n))) errors.weekdays = 'Hãy chọn thứ trong tuần';
  if (Object.keys(errors).length) throw invalid(errors);
  return { libraryId: libraryId as string | null, from, to, weekdays: weekdays as number[] };
}

@Controller('v1/circulation/calendar')
@Access({ roles: ['circulation_desk', 'circulation_manager'] })
export class CalendarController {
  constructor(@Inject(LibraryCalendar) private readonly calendar: LibraryCalendar) {}

  @Get()
  list(@Query('libraryId') libraryId: unknown) {
    if (typeof libraryId !== 'string' || !UUID.test(libraryId)) throw invalid({ libraryId: 'Hãy chọn cơ sở' });
    return this.calendar.list(libraryId);
  }

  @Post()
  @HttpCode(200)
  close(@Body() body: Record<string, unknown> | undefined, @CurrentUser() user: Principal) {
    return this.calendar.close(body ?? {}, user);
  }

  @Post('remove')
  @HttpCode(200)
  reopen(@Body() body: Record<string, unknown> | undefined, @CurrentUser() user: Principal) {
    return this.calendar.reopen(body ?? {}, user);
  }
}
