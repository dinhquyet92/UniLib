import { createHash, createPublicKey, type JsonWebKey as Jwk, randomInt, timingSafeEqual, verify } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import type { Database, Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { BackgroundJob } from '../../jobs/background-job.js';
import { audit } from '../catalog/public/audit.js';
import type { Features } from '../events/public/features.js';
import type { Notifier } from '../notification/public/notify.js';

/** Cờ tính năng đọc offline (docs/dac-ta/doc-offline.md), mặc định tắt. */
export const FEATURE = 'offline_reading';
export const NOTICE = 'reader_device_changed';

export interface OfflineSettings {
  readonly maxDevices: number;
  readonly changesPer30Days: number;
  readonly resetWaitHours: number;
  readonly idleDays: number;
  readonly cacheMb: number;
  readonly cacheMbMax: number;
}

export interface DeviceView {
  readonly id: string;
  readonly name: string;
  readonly primary: boolean;
  readonly createdAt: string;
  readonly lastSeenAt: string;
}

export interface DeviceList {
  readonly enabled: boolean;
  readonly limit: number;
  readonly cacheMb: number;
  readonly maxMb: number;
  readonly devices: readonly DeviceView[];
  readonly requests: readonly { readonly id: string; readonly name: string; readonly createdAt: string }[];
  readonly reset: { readonly effectiveAt: string } | null;
}

type Change = 'added' | 'removed' | 'primary' | 'reset';

export type RequestStatus =
  | { readonly status: 'pending' | 'cancelled' | 'expired' | 'locked' }
  | { readonly status: 'active'; readonly id: string; readonly seq: number };

export type Registered =
  | { readonly status: 'active'; readonly id: string; readonly seq: number; readonly primary: true }
  | { readonly status: 'pending'; readonly requestId: string; readonly code: string };

/** Kết quả mở khoá cho media-gateway. */
export type Unlocked =
  | { readonly ok: true; readonly deviceId: string; readonly nextSeq: number }
  | { readonly ok: false; readonly status: 403 | 409; readonly reason: string };

interface DeviceRow extends Record<string, unknown> {
  id: string;
  name: string;
  isPrimary: boolean;
  createdAt: Date;
  lastSeenAt: Date;
  seq: number;
  publicKey: Jwk;
}

const REQUEST_MINUTES = 15;
const MAX_ATTEMPTS = 5;
const PROOF_SKEW_MS = 2 * 60_000;
const PROOF = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(\d{10,14})\.([A-Za-z0-9+/]{40,200}={0,2})$/i;
const B64URL = /^[\w-]{43}$/;

const hash = (value: string) => createHash('sha256').update(value).digest();

/** Lỗi nghiệp vụ trả về cho trình duyệt kèm lý do để giao diện nói đúng điều cần làm. */
const fail = (status: number, reason: string, extra: object = {}) => new HttpException({ reason, ...extra }, status);

/** Chỉ nhận đúng khoá công khai ECDSA P-256 dạng JWK; bỏ mọi trường khác, kể cả khoá riêng nếu ai đó gửi nhầm. */
export function parsePublicKey(raw: unknown): Jwk {
  const input = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const { kty, crv, x, y } = input;
  if (kty !== 'EC' || crv !== 'P-256' || typeof x !== 'string' || typeof y !== 'string' || !B64URL.test(x) || !B64URL.test(y)) {
    throw fail(400, 'bad_key');
  }
  const key: Jwk = { kty, crv, x, y };
  try {
    createPublicKey({ key, format: 'jwk' });
  } catch {
    throw fail(400, 'bad_key');
  }
  return key;
}

export function parseName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
  if (name.length < 1 || name.length > 60 || name.includes('\u0000')) throw fail(400, 'bad_name');
  return name;
}

/** ECDSA P-256 SHA-256, chữ ký dạng r||s (WebCrypto). */
export function verifySignature(key: Jwk, message: string, signature: Buffer): boolean {
  try {
    return verify('sha256', Buffer.from(message), { key: createPublicKey({ key, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, signature);
  } catch {
    return false;
  }
}

/** Sổ thiết bị đọc offline: đăng ký, duyệt, gỡ, đặt lại, và mở khoá cho media-gateway. */
export class ReaderDevices {
  constructor(
    private readonly db: Database,
    private readonly features: Features,
    private readonly notifier: Notifier,
    private readonly settings: OfflineSettings,
  ) {}

  enabled(): Promise<boolean> {
    return this.features.isOn(FEATURE);
  }

  async list(personId: string): Promise<DeviceList> {
    const enabled = await this.enabled();
    return this.db.transaction(async (tx) => {
      await this.apply(tx, personId);
      const devices = await this.active(tx, personId);
      const requests = await tx.query<{ id: string; name: string; createdAt: Date }>(sql`
        SELECT id, device_name AS name, created_at AS "createdAt" FROM access.device_request
         WHERE person_id = ${personId} AND kind = 'add' AND status = 'pending' AND expires_at > now() ORDER BY created_at`);
      const [reset] = await tx.query<{ effectiveAt: Date }>(sql`
        SELECT effective_at AS "effectiveAt" FROM access.device_request
         WHERE person_id = ${personId} AND kind = 'reset' AND status = 'pending'`);
      return {
        enabled, limit: this.settings.maxDevices, cacheMb: this.settings.cacheMb, maxMb: this.settings.cacheMbMax,
        devices: devices.map((device) => view(device)),
        requests: requests.map(({ id, name, createdAt }) => ({ id, name, createdAt: createdAt.toISOString() })),
        reset: reset ? { effectiveAt: reset.effectiveAt.toISOString() } : null,
      };
    });
  }

  /** Máy đầu tiên thành máy chính ngay; máy thứ 2 và 3 chờ máy chính duyệt bằng mã 6 số. */
  async register(personId: string, rawName: unknown, rawKey: unknown): Promise<Registered> {
    const [name, key] = [parseName(rawName), parsePublicKey(rawKey)];
    if (!(await this.enabled())) throw fail(403, 'disabled');
    return this.db.transaction(async (tx): Promise<Registered> => {
      await this.lock(tx, personId);
      await this.apply(tx, personId);
      const devices = await this.active(tx, personId);
      if (devices.length === 0) {
        const id = await this.insertDevice(tx, personId, name, key, true);
        await audit(tx, personId, 'device.register', `devices/${personId}`, { device: id, primary: true });
        return { status: 'active', id, seq: 1, primary: true };
      }
      if (devices.length >= this.settings.maxDevices) throw fail(409, 'too_many', { limit: this.settings.maxDevices });
      await tx.query(sql`
        UPDATE access.device_request SET status = 'cancelled' WHERE person_id = ${personId} AND kind = 'add' AND status = 'pending'`);
      const code = String(randomInt(100_000, 1_000_000));
      const [row] = await tx.query<{ id: string }>(sql`
        INSERT INTO access.device_request (person_id, kind, device_name, public_key, code_hash, expires_at)
        VALUES (${personId}, 'add', ${name}, ${JSON.stringify(key)}, ${hash(code)}, now() + make_interval(mins => ${REQUEST_MINUTES}))
        RETURNING id`);
      return { status: 'pending', requestId: (row as { id: string }).id, code };
    });
  }

  requestStatus(personId: string, id: string): Promise<RequestStatus> {
    return this.db.transaction(async (tx): Promise<RequestStatus> => {
      await this.apply(tx, personId);
      const [request] = await tx.query<{ status: string; deviceId: string | null; expired: boolean }>(sql`
        SELECT status, device_id AS "deviceId", expires_at <= now() AND kind = 'add' AS expired FROM access.device_request
         WHERE id = ${id} AND person_id = ${personId}`);
      if (!request) throw fail(404, 'no_request');
      if ((request.status === 'approved' || request.status === 'done') && request.deviceId) {
        const [device] = await tx.query<{ seq: number }>(sql`
          SELECT seq FROM access.reader_device WHERE id = ${request.deviceId} AND person_id = ${personId} AND revoked_at IS NULL`);
        if (!device) return { status: 'cancelled' };
        return { status: 'active', id: request.deviceId, seq: device.seq };
      }
      if (request.status === 'pending' && request.expired) return { status: 'expired' };
      return { status: request.status as 'pending' | 'cancelled' | 'expired' | 'locked' };
    });
  }

  /** Máy chính nhập mã đang hiện trên máy mới. */
  approve(personId: string, proof: string | undefined, path: string, requestId: string, code: unknown): Promise<{ readonly approved: true }> {
    if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw fail(400, 'bad_code');
    return this.withNotices(personId, async (tx, notify): Promise<{ readonly approved: true } | { readonly approved: false; readonly locked: boolean }> => {
      await this.lock(tx, personId);
      const actor = await this.prove(tx, personId, proof, 'POST', path);
      if (!actor.isPrimary) throw fail(403, 'not_primary');
      const [request] = await tx.query<{ name: string; key: Jwk; codeHash: Buffer; attempts: number }>(sql`
        SELECT device_name AS name, public_key AS key, code_hash AS "codeHash", attempts FROM access.device_request
         WHERE id = ${requestId} AND person_id = ${personId} AND kind = 'add' AND status = 'pending' AND expires_at > now() FOR UPDATE`);
      if (!request) throw fail(404, 'no_request');
      const matches = request.attempts < MAX_ATTEMPTS && timingSafeEqual(request.codeHash, hash(code));
      if (!matches) {
        const attempts = request.attempts + 1;
        await tx.query(sql`
          UPDATE access.device_request SET attempts = ${attempts}, status = ${attempts >= MAX_ATTEMPTS ? 'locked' : 'pending'}
           WHERE id = ${requestId}`);
        // Giao dịch phải chốt số lần thử, nên trả kết quả thay vì ném lỗi ở đây.
        return { approved: false, locked: attempts >= MAX_ATTEMPTS };
      }
      if ((await this.active(tx, personId)).length >= this.settings.maxDevices) throw fail(409, 'too_many', { limit: this.settings.maxDevices });
      const id = await this.insertDevice(tx, personId, request.name, request.key, false);
      await tx.query(sql`UPDATE access.device_request SET status = 'approved', device_id = ${id} WHERE id = ${requestId}`);
      await audit(tx, personId, 'device.approve', `devices/${personId}`, { device: id, by: actor.id });
      notify('added', request.name);
      return { approved: true };
    }).then((result) => {
      if (!result.approved) throw result.locked ? fail(429, 'locked') : fail(400, 'bad_code');
      return result;
    });
  }

  /** Máy chính gỡ máy khác, hoặc một máy tự gỡ mình. */
  remove(personId: string, proof: string | undefined, path: string, targetId: string): Promise<{ readonly removed: true }> {
    return this.withNotices(personId, async (tx, notify) => {
      await this.lock(tx, personId);
      const actor = await this.prove(tx, personId, proof, 'DELETE', path);
      const target = (await this.active(tx, personId)).find(({ id }) => id === targetId);
      if (!target) throw fail(404, 'no_device');
      if (actor.id !== target.id && !actor.isPrimary) throw fail(403, 'not_primary');
      if (target.isPrimary && (await this.active(tx, personId)).length > 1) throw fail(409, 'primary');
      const [recent] = await tx.query<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM access.reader_device
         WHERE person_id = ${personId} AND revoked_by IN ('self', 'primary') AND revoked_at > now() - interval '30 days'`);
      if ((recent?.n ?? 0) >= this.settings.changesPer30Days) throw fail(429, 'too_many_changes', { limit: this.settings.changesPer30Days });
      await tx.query(sql`
        UPDATE access.reader_device SET revoked_at = now(), revoked_by = ${actor.id === target.id ? 'self' : 'primary'}
         WHERE id = ${targetId}`);
      await audit(tx, personId, 'device.remove', `devices/${personId}`, { device: targetId, by: actor.id });
      notify('removed', target.name);
      return { removed: true as const };
    });
  }

  makePrimary(personId: string, proof: string | undefined, path: string, targetId: string): Promise<{ readonly primary: true }> {
    return this.withNotices(personId, async (tx, notify) => {
      await this.lock(tx, personId);
      const actor = await this.prove(tx, personId, proof, 'POST', path);
      if (!actor.isPrimary) throw fail(403, 'not_primary');
      const target = (await this.active(tx, personId)).find(({ id }) => id === targetId);
      if (!target || target.id === actor.id) throw fail(404, 'no_device');
      await tx.query(sql`UPDATE access.reader_device SET is_primary = false WHERE id = ${actor.id}`);
      await tx.query(sql`UPDATE access.reader_device SET is_primary = true WHERE id = ${targetId}`);
      await audit(tx, personId, 'device.make_primary', `devices/${personId}`, { from: actor.id, to: targetId });
      notify('primary', target.name);
      return { primary: true as const };
    });
  }

  /**
   * Mất máy chính: chờ rồi mọi máy cũ bị thu hồi, máy đang xin thành máy chính. Không cần bằng chứng thiết bị vì
   * máy chính đã mất; người xin đã đăng nhập, và email báo cho người đó để huỷ nếu không phải mình.
   */
  async requestReset(personId: string, rawName: unknown, rawKey: unknown): Promise<{ readonly requestId: string; readonly effectiveAt: string }> {
    const [name, key] = [parseName(rawName), parsePublicKey(rawKey)];
    if (!(await this.enabled())) throw fail(403, 'disabled');
    return this.withNotices(personId, async (tx, notify) => {
      await this.lock(tx, personId);
      await this.apply(tx, personId);
      await tx.query(sql`UPDATE access.device_request SET status = 'cancelled' WHERE person_id = ${personId} AND kind = 'reset' AND status = 'pending'`);
      const [row] = await tx.query<{ id: string; effectiveAt: Date }>(sql`
        INSERT INTO access.device_request (person_id, kind, device_name, public_key, expires_at, effective_at)
        VALUES (${personId}, 'reset', ${name}, ${JSON.stringify(key)}, now() + make_interval(hours => ${this.settings.resetWaitHours}) + interval '30 days',
                now() + make_interval(hours => ${this.settings.resetWaitHours}))
        RETURNING id, effective_at AS "effectiveAt"`);
      const created = row as { id: string; effectiveAt: Date };
      await audit(tx, personId, 'device.reset_request', `devices/${personId}`, { request: created.id });
      notify('reset', name);
      return { requestId: created.id, effectiveAt: created.effectiveAt.toISOString() };
    });
  }

  /**
   * Huỷ yêu cầu đặt lại: bằng chứng của một máy còn hiệu lực (người giữ máy cũ thấy lạ), hoặc đúng mã yêu cầu do chính
   * máy đã xin giữ (đổi ý). Huỷ chỉ làm mất yêu cầu chờ, không thể làm hại ai.
   */
  cancelReset(personId: string, proof: string | undefined, path: string, requestId?: unknown): Promise<{ readonly cancelled: boolean }> {
    return this.db.transaction(async (tx) => {
      await this.lock(tx, personId);
      const own = typeof requestId === 'string' && /^[0-9a-f-]{36}$/i.test(requestId) ? requestId : null;
      const by = own ? null : (await this.prove(tx, personId, proof, 'POST', path)).id;
      const done = await tx.query(sql`
        UPDATE access.device_request SET status = 'cancelled'
         WHERE person_id = ${personId} AND kind = 'reset' AND status = 'pending' AND (${own}::uuid IS NULL OR id = ${own}::uuid) RETURNING id`);
      if (done.length > 0) await audit(tx, personId, 'device.reset_cancel', `devices/${personId}`, { by });
      return { cancelled: done.length > 0 };
    });
  }

  /** Thủ thư đã xác minh người, đặt lại ngay không chờ. */
  librarianReset(staffId: string, personId: string): Promise<{ readonly revoked: number }> {
    return this.withNotices(personId, async (tx, notify) => {
      const [person] = await tx.query(sql`SELECT 1 FROM iam.person WHERE id = ${personId} FOR UPDATE`);
      if (!person) throw fail(404, 'no_person');
      const revoked = await tx.query(sql`
        UPDATE access.reader_device SET revoked_at = now(), revoked_by = 'librarian', is_primary = false
         WHERE person_id = ${personId} AND revoked_at IS NULL RETURNING id`);
      await tx.query(sql`
        UPDATE access.device_request SET status = 'cancelled' WHERE person_id = ${personId} AND status = 'pending'`);
      await audit(tx, staffId, 'device.librarian_reset', `devices/${personId}`, { revoked: revoked.length });
      notify('reset', 'thủ thư');
      return { revoked: revoked.length };
    });
  }

  /**
   * media-gateway hỏi khi mở khoá đệm; chạy trong giao dịch của việc hỏi quyền. Seq lệch nghĩa là có hai bản
   * của cùng một máy (chép profile): thu hồi máy đó, lần mở sau phải đăng ký lại. Trả kết quả, không ném lỗi,
   * để việc thu hồi được chốt.
   */
  async unlock(
    tx: Tx, personId: string, request: { readonly deviceId: string; readonly nonce: string; readonly seq: number; readonly sig: string },
  ): Promise<Unlocked> {
    if (!(await this.features.isOn(FEATURE))) return { ok: false, status: 403, reason: 'offline_off' };
    const [device] = await tx.query<DeviceRow & { revokedAt: Date | null }>(sql`
      SELECT id, public_key AS "publicKey", seq, revoked_at AS "revokedAt", name FROM access.reader_device
       WHERE id = ${request.deviceId} AND person_id = ${personId} FOR UPDATE`);
    if (!device) return { ok: false, status: 403, reason: 'device_unknown' };
    if (device.revokedAt) return { ok: false, status: 403, reason: 'device_revoked' };
    const signature = Buffer.from(request.sig, 'base64');
    if (!verifySignature(device.publicKey, `unlock|${request.nonce}|${request.seq}`, signature)) {
      return { ok: false, status: 403, reason: 'bad_signature' };
    }
    if (request.seq !== device.seq) {
      await tx.query(sql`
        UPDATE access.reader_device SET revoked_at = now(), revoked_by = 'fork', is_primary = false WHERE id = ${device.id}`);
      await audit(tx, personId, 'device.fork_detected', `devices/${personId}`, { device: device.id });
      return { ok: false, status: 409, reason: 'fork_detected' };
    }
    await tx.query(sql`UPDATE access.reader_device SET seq = seq + 1, last_seen_at = now() WHERE id = ${device.id}`);
    return { ok: true, deviceId: device.id, nextSeq: device.seq + 1 };
  }

  /** Bằng chứng: `<mã máy>.<giờ ms>.<chữ ký>` trên `<PHƯƠNG THỨC> <đường dẫn>|<giờ ms>`. Máy phải còn hiệu lực và của chính người gọi. */
  async prove(tx: Tx, personId: string, header: string | undefined, method: string, path: string, now = Date.now()): Promise<DeviceRow> {
    const match = PROOF.exec(header ?? '');
    if (!match) throw fail(428, 'proof_required');
    const [, deviceId, at, sig] = match as unknown as [string, string, string, string];
    if (Math.abs(now - Number(at)) > PROOF_SKEW_MS) throw fail(401, 'proof_expired');
    const device = (await this.active(tx, personId)).find(({ id }) => id === deviceId.toLowerCase());
    if (!device) throw fail(401, 'device_unknown');
    if (!verifySignature(device.publicKey, `${method} ${path}|${at}`, Buffer.from(sig, 'base64'))) throw fail(401, 'bad_signature');
    return device;
  }

  /** Việc nền: gỡ máy lâu không mở, đóng yêu cầu hết hạn. */
  @BackgroundJob({ name: 'Gỡ thiết bị đọc offline lâu không dùng', everyMs: 60 * 60_000, scope: 'tenant' })
  async cleanUp(): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.query(sql`
        UPDATE access.reader_device SET revoked_at = now(), revoked_by = 'idle', is_primary = false
         WHERE revoked_at IS NULL AND last_seen_at < now() - make_interval(days => ${this.settings.idleDays})`);
      await tx.query(sql`UPDATE access.device_request SET status = 'expired' WHERE status = 'pending' AND expires_at <= now()`);
      await tx.query(sql`DELETE FROM access.device_request WHERE status <> 'pending' AND created_at < now() - interval '30 days'`);
    });
  }

  /** Đặt lại đã hết thời gian chờ thì có hiệu lực, ở lần đầu người đó gọi sau đó. */
  private async apply(tx: Tx, personId: string): Promise<void> {
    const [due] = await tx.query<{ id: string; name: string; key: Jwk }>(sql`
      SELECT id, device_name AS name, public_key AS key FROM access.device_request
       WHERE person_id = ${personId} AND kind = 'reset' AND status = 'pending' AND effective_at <= now() FOR UPDATE`);
    if (!due) return;
    await tx.query(sql`
      UPDATE access.reader_device SET revoked_at = now(), revoked_by = 'reset', is_primary = false
       WHERE person_id = ${personId} AND revoked_at IS NULL`);
    const id = await this.insertDevice(tx, personId, due.name, due.key, true);
    await tx.query(sql`UPDATE access.device_request SET status = 'done', device_id = ${id} WHERE id = ${due.id}`);
    await audit(tx, personId, 'device.reset_done', `devices/${personId}`, { device: id });
  }

  private async lock(tx: Tx, personId: string): Promise<void> {
    await tx.query(sql`SELECT 1 FROM iam.person WHERE id = ${personId} FOR UPDATE`);
  }

  private active(tx: Tx, personId: string): Promise<DeviceRow[]> {
    return tx.query<DeviceRow>(sql`
      SELECT id, name, is_primary AS "isPrimary", created_at AS "createdAt", last_seen_at AS "lastSeenAt", seq, public_key AS "publicKey"
        FROM access.reader_device WHERE person_id = ${personId} AND revoked_at IS NULL ORDER BY created_at`);
  }

  private async insertDevice(tx: Tx, personId: string, name: string, key: Jwk, primary: boolean): Promise<string> {
    const [row] = await tx.query<{ id: string }>(sql`
      INSERT INTO access.reader_device (person_id, name, public_key, is_primary)
      VALUES (${personId}, ${name}, ${JSON.stringify(key)}, ${primary}) RETURNING id`);
    return (row as { id: string }).id;
  }

  /**
   * Chạy trong một giao dịch, gửi thư sau khi đã chốt. Không gửi trong giao dịch: thư tham chiếu tới hồ sơ bạn đọc
   * mà giao dịch đang khoá dòng đó, hai bên sẽ chờ nhau.
   */
  private async withNotices<T>(personId: string, run: (tx: Tx, notify: (what: Change, name: string) => void) => Promise<T>): Promise<T> {
    const notices: { what: Change; name: string }[] = [];
    const result = await this.db.transaction((tx) => run(tx, (what, name) => void notices.push({ what, name })));
    for (const { what, name } of notices) {
      await this.notifier.send({ personId, template: NOTICE, data: { what, name }, ref: `devices/${personId}` });
    }
    return result;
  }
}

const view = (device: DeviceRow): DeviceView => ({
  id: device.id, name: device.name, primary: device.isPrimary,
  createdAt: device.createdAt.toISOString(), lastSeenAt: device.lastSeenAt.toISOString(),
});
