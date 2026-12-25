import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { SpaceEvents } from '@unilib/contracts/events/space';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';
import { emitter } from '../events/public/emit.js';
import { Features } from '../events/public/features.js';

type Raw = Record<string, unknown>;
const emit = emitter<SpaceEvents>();

// Giả định, chờ quy chế của trường (docs/dac-ta/phong-ghi-chu.md, mục 1).
const DAYS_AHEAD = 14;
const MAX_UPCOMING = 3;
const CHECK_IN_EARLY = 15; // phút

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):(00|15|30|45)$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
/** Ngày có thật, dạng YYYY-MM-DD. Để trống là hôm nay theo giờ Việt Nam. */
function dayOf(value: unknown): string {
  if (value === undefined || value === '') return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
  if (typeof value !== 'string' || !DATE.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw invalid({ date: 'Ngày không hợp lệ' });
  }
  return value;
}
/** null: quản lý mọi cơ sở. */
const librariesOf = ({ roles }: Principal): string[] | null => {
  const mine = roles.filter(({ role }) => role === 'space_manager');
  return mine.some(({ libraryId }) => libraryId === null) ? null : mine.map(({ libraryId }) => libraryId!);
};

interface Slot { readonly personId: string; readonly roomId: string; readonly startsAt: Date; readonly endsAt: Date }

@Injectable()
export class Rooms {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(Features) private readonly features: Features,
  ) {}

  private async requireOn(): Promise<void> {
    if (!(await this.features.isOn('rooms'))) throw new NotFoundException('Thư viện chưa mở phần đặt phòng');
  }

  /** Phòng đang dùng và giờ đã có người đặt trong ngày. Không cho biết ai đặt. */
  async day(date: unknown) {
    const day = dayOf(date);
    if (!(await this.features.isOn('rooms'))) return { enabled: false, date: day, rooms: [] };
    const rooms = await this.db.transaction((tx) => tx.query(sql`
      SELECT r.id, r.name, r.capacity, r.features, r.max_minutes AS "maxMinutes", l.name AS library,
             to_char(r.open_from, 'HH24:MI') AS "openFrom", to_char(r.open_to, 'HH24:MI') AS "openTo",
             coalesce((SELECT jsonb_agg(jsonb_build_object(
                         'from', to_char(lower(b.slot) AT TIME ZONE l.timezone, 'HH24:MI'),
                         'to', to_char(upper(b.slot) AT TIME ZONE l.timezone, 'HH24:MI')) ORDER BY b.slot)
                         FROM space.booking b
                        WHERE (b.tenant_id, b.room_id) = (r.tenant_id, r.id) AND b.state IN ('booked','checked_in')
                          AND b.slot && tstzrange(${day}::date::timestamp AT TIME ZONE l.timezone,
                                                  (${day}::date + 1)::timestamp AT TIME ZONE l.timezone)), '[]') AS busy
        FROM space.room r JOIN iam.library l ON (l.tenant_id, l.id) = (r.tenant_id, r.library_id)
       WHERE r.active
       ORDER BY l.code, r.name`));
    return { enabled: true, date: day, rooms };
  }

  async mine(personId: string) {
    if (!(await this.features.isOn('rooms'))) return { enabled: false, bookings: [] };
    const bookings = await this.db.transaction((tx) => tx.query(sql`
      SELECT b.id, b.state, r.name AS room, l.name AS library, l.timezone, lower(b.slot) AS "startsAt", upper(b.slot) AS "endsAt"
        FROM space.booking b
        JOIN space.room r ON (r.tenant_id, r.id) = (b.tenant_id, b.room_id)
        JOIN iam.library l ON (l.tenant_id, l.id) = (r.tenant_id, r.library_id)
       WHERE b.person_id = ${personId} AND b.state IN ('booked','checked_in') AND upper(b.slot) > now()
       ORDER BY b.slot`));
    return { enabled: true, bookings };
  }

  async book(personId: string, roomId: string, body: Raw) {
    await this.requireOn();
    const date = dayOf(body.date);
    const { from, to } = body;
    if (typeof from !== 'string' || !TIME.test(from)) throw invalid({ from: 'Giờ bắt đầu phải tròn 15 phút' });
    if (typeof to !== 'string' || !TIME.test(to)) throw invalid({ to: 'Giờ kết thúc phải tròn 15 phút' });
    if (from >= to) throw invalid({ to: 'Giờ kết thúc phải sau giờ bắt đầu' });
    try {
      return await this.db.transaction(async (tx) => {
        const [room] = await tx.query<{ openFrom: string; openTo: string; maxMinutes: number; startsAt: Date; endsAt: Date; past: boolean; far: boolean }>(sql`
          SELECT to_char(r.open_from, 'HH24:MI') AS "openFrom", to_char(r.open_to, 'HH24:MI') AS "openTo", r.max_minutes AS "maxMinutes",
                 (${date}::date + ${from}::time) AT TIME ZONE l.timezone AS "startsAt",
                 (${date}::date + ${to}::time) AT TIME ZONE l.timezone AS "endsAt",
                 (${date}::date + ${from}::time) AT TIME ZONE l.timezone <= now() AS past,
                 ${date}::date > (now() AT TIME ZONE l.timezone)::date + ${DAYS_AHEAD}::int AS far
            FROM space.room r JOIN iam.library l ON (l.tenant_id, l.id) = (r.tenant_id, r.library_id)
           WHERE r.id = ${roomId} AND r.active`);
        if (!room) throw new NotFoundException('Không còn phòng này');
        if (from < room.openFrom || to > room.openTo) throw invalid({ from: `Phòng mở từ ${room.openFrom} đến ${room.openTo}` });
        if (minutes(to) - minutes(from) > room.maxMinutes) throw invalid({ to: `Mỗi lượt tối đa ${room.maxMinutes} phút` });
        if (room.past) throw invalid({ from: 'Giờ này đã qua' });
        if (room.far) throw invalid({ date: `Chỉ đặt trước tối đa ${DAYS_AHEAD} ngày` });

        // Xếp hàng các lần đặt của cùng một người, để hai cú bấm cùng lúc không vượt hạn mức.
        await tx.query(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`booking:${tx.tenantId}:${personId}`}, 0))`);
        const [mine] = await tx.query<{ upcoming: number; overlapping: boolean }>(sql`
          SELECT count(*)::int AS upcoming,
                 coalesce(bool_or(slot && tstzrange(${room.startsAt}, ${room.endsAt})), false) AS overlapping
            FROM space.booking
           WHERE person_id = ${personId} AND state IN ('booked','checked_in') AND upper(slot) > now()`);
        if (mine!.overlapping) throw new ConflictException('Bạn đã đặt một chỗ khác trong giờ này');
        if (mine!.upcoming >= MAX_UPCOMING) throw new ConflictException(`Mỗi người giữ tối đa ${MAX_UPCOMING} lượt đặt chưa kết thúc`);
        const [booking] = await tx.query<{ id: string }>(sql`
          INSERT INTO space.booking (room_id, person_id, slot)
          VALUES (${roomId}, ${personId}, tstzrange(${room.startsAt}, ${room.endsAt})) RETURNING id`);
        await emit(tx, 'vn.edu.unilib.booking.created.v1', `bookings/${booking!.id}`,
          await this.eventData(tx, { personId, roomId, startsAt: room.startsAt, endsAt: room.endsAt }));
        return { id: booking!.id };
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23P01') throw new ConflictException('Giờ này vừa có người đặt, hãy chọn giờ khác');
      throw error;
    }
  }

  async cancelOwn(personId: string, id: string) {
    await this.requireOn();
    await this.db.transaction(async (tx) => {
      const [booking] = await tx.query<Slot>(sql`
        UPDATE space.booking b SET state = 'cancelled'
         WHERE id = ${id} AND person_id = ${personId} AND state = 'booked' AND upper(slot) > now()
        RETURNING b.person_id AS "personId", b.room_id AS "roomId", lower(b.slot) AS "startsAt", upper(b.slot) AS "endsAt"`);
      if (!booking) throw new NotFoundException('Không còn lượt đặt này để huỷ');
      await emit(tx, 'vn.edu.unilib.booking.cancelled.v1', `bookings/${id}`, { ...(await this.eventData(tx, booking)), by: 'member' });
    });
    return { state: 'cancelled' };
  }

  async manage(date: unknown, user: Principal) {
    const day = dayOf(date);
    const only = librariesOf(user);
    return this.db.transaction(async (tx) => {
      const libraries = await tx.query(sql`
        SELECT id, name FROM iam.library WHERE ${only}::uuid[] IS NULL OR id = ANY (${only}::uuid[]) ORDER BY code`);
      const rooms = await tx.query(sql`
        SELECT r.id, r.library_id AS "libraryId", r.name, r.capacity, r.features, r.active, r.max_minutes AS "maxMinutes",
               to_char(r.open_from, 'HH24:MI') AS "openFrom", to_char(r.open_to, 'HH24:MI') AS "openTo"
          FROM space.room r
         WHERE ${only}::uuid[] IS NULL OR r.library_id = ANY (${only}::uuid[])
         ORDER BY r.active DESC, r.name`);
      const bookings = await tx.query(sql`
        SELECT b.id, b.room_id AS "roomId", b.state, p.full_name AS "personName", p.external_id AS "personCode",
               to_char(lower(b.slot) AT TIME ZONE l.timezone, 'HH24:MI') AS "from",
               to_char(upper(b.slot) AT TIME ZONE l.timezone, 'HH24:MI') AS "to",
               (b.state = 'booked' AND upper(b.slot) > now() AND now() >= lower(b.slot) - make_interval(mins => ${CHECK_IN_EARLY}::int)) AS "canCheckIn",
               (b.state = 'booked' AND now() >= lower(b.slot)) AS "canMiss",
               (b.state = 'booked' AND upper(b.slot) > now()) AS "canCancel"
          FROM space.booking b
          JOIN space.room r ON (r.tenant_id, r.id) = (b.tenant_id, b.room_id)
          JOIN iam.library l ON (l.tenant_id, l.id) = (r.tenant_id, r.library_id)
          JOIN iam.person p ON (p.tenant_id, p.id) = (b.tenant_id, b.person_id)
         WHERE (${only}::uuid[] IS NULL OR r.library_id = ANY (${only}::uuid[]))
           AND b.slot && tstzrange(${day}::date::timestamp AT TIME ZONE l.timezone, (${day}::date + 1)::timestamp AT TIME ZONE l.timezone)
         ORDER BY b.slot`);
      return { date: day, libraries, rooms, bookings };
    });
  }

  async save(id: string | null, body: Raw, user: Principal) {
    const room = parseRoom(body);
    const only = librariesOf(user);
    const covers = (libraryId: string) => only === null || only.includes(libraryId);
    if (!covers(room.libraryId)) throw new ForbiddenException('Bạn không quản lý cơ sở này');
    try {
      return await this.db.transaction(async (tx) => {
        const [library] = await tx.query(sql`SELECT 1 AS found FROM iam.library WHERE id = ${room.libraryId}`);
        if (!library) throw invalid({ libraryId: 'Không có cơ sở này' });
        let saved = id;
        if (id === null) {
          [{ id: saved }] = await tx.query<{ id: string }>(sql`
            INSERT INTO space.room (library_id, name, capacity, features, open_from, open_to, max_minutes, active)
            VALUES (${room.libraryId}, ${room.name}, ${room.capacity}, ${room.features}, ${room.openFrom}, ${room.openTo},
                    ${room.maxMinutes}, ${room.active}) RETURNING id`) as [{ id: string }];
        } else {
          const [old] = await tx.query<{ libraryId: string }>(sql`SELECT library_id AS "libraryId" FROM space.room WHERE id = ${id} FOR UPDATE`);
          if (!old || !covers(old.libraryId)) throw new NotFoundException('Không còn phòng này');
          await tx.query(sql`
            UPDATE space.room SET library_id = ${room.libraryId}, name = ${room.name}, capacity = ${room.capacity}, features = ${room.features},
                   open_from = ${room.openFrom}, open_to = ${room.openTo}, max_minutes = ${room.maxMinutes}, active = ${room.active}
             WHERE id = ${id}`);
        }
        await audit(tx, actorOf(user), id === null ? 'space.room.create' : 'space.room.update', 'space.room', { id: saved, ...room });
        return { id: saved };
      });
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw invalid({ name: 'Cơ sở này đã có phòng cùng tên' });
      throw error;
    }
  }

  async mark(id: string, state: unknown, user: Principal) {
    if (state !== 'checked_in' && state !== 'no_show' && state !== 'cancelled') throw invalid({ state: 'Trạng thái không hợp lệ' });
    const only = librariesOf(user);
    await this.db.transaction(async (tx) => {
      const [booking] = await tx.query<Slot>(sql`
        UPDATE space.booking b SET state = ${state}
          FROM space.room r
         WHERE b.id = ${id} AND (r.tenant_id, r.id) = (b.tenant_id, b.room_id) AND b.state = 'booked'
           AND CASE ${state}::text
                 WHEN 'checked_in' THEN upper(b.slot) > now() AND now() >= lower(b.slot) - make_interval(mins => ${CHECK_IN_EARLY}::int)
                 WHEN 'no_show' THEN now() >= lower(b.slot)
                 ELSE upper(b.slot) > now() END
           AND (${only}::uuid[] IS NULL OR r.library_id = ANY (${only}::uuid[]))
        RETURNING b.person_id AS "personId", b.room_id AS "roomId", lower(b.slot) AS "startsAt", upper(b.slot) AS "endsAt"`);
      if (!booking) throw new ConflictException('Lượt đặt này không còn làm được việc đó, hãy tải lại trang');
      if (state === 'cancelled') {
        await emit(tx, 'vn.edu.unilib.booking.cancelled.v1', `bookings/${id}`, { ...(await this.eventData(tx, booking)), by: 'staff' });
      }
      await audit(tx, actorOf(user), `space.booking.${state}`, 'space.booking', { id });
    });
    return { state };
  }

  private async eventData(tx: Tx, { personId, roomId, startsAt, endsAt }: Slot) {
    const [person] = await tx.query<{ code: string | null }>(sql`SELECT external_id AS code FROM iam.person WHERE id = ${personId}`);
    return { personId, personCode: person?.code ?? null, roomId, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() };
  }
}

function parseRoom(body: Raw) {
  const errors: Record<string, string> = {};
  const name = typeof body.name === 'string' ? body.name.trim().normalize('NFC') : '';
  if (!name || name.length > 100) errors.name = 'Hãy đặt tên phòng, tối đa 100 ký tự';
  const libraryId = typeof body.libraryId === 'string' && UUID.test(body.libraryId) ? body.libraryId : '';
  if (!libraryId) errors.libraryId = 'Hãy chọn cơ sở';
  const capacity = Number(body.capacity);
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 1000) errors.capacity = 'Sức chứa từ 1 đến 1000';
  const maxMinutes = Number(body.maxMinutes ?? 120);
  if (!Number.isInteger(maxMinutes) || maxMinutes < 15 || maxMinutes > 720 || maxMinutes % 15) errors.maxMinutes = 'Từ 15 đến 720 phút, tròn 15 phút';
  const openFrom = String(body.openFrom ?? '07:00');
  const openTo = String(body.openTo ?? '21:00');
  if (!TIME.test(openFrom)) errors.openFrom = 'Giờ mở phải tròn 15 phút';
  if (!TIME.test(openTo) || openTo <= openFrom) errors.openTo = 'Giờ đóng phải tròn 15 phút và sau giờ mở';
  const features = Array.isArray(body.features)
    ? [...new Set(body.features.filter((f): f is string => typeof f === 'string').map((f) => f.trim()).filter(Boolean))] : [];
  if (features.length > 20 || features.some((f) => f.length > 50)) errors.features = 'Tối đa 20 tiện nghi, mỗi mục 50 ký tự';
  if (Object.keys(errors).length) throw invalid(errors);
  return { name, libraryId, capacity, maxMinutes, openFrom, openTo, features, active: body.active !== false };
}
