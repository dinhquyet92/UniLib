import { createHash } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Principal } from '../../auth/public.js';
import { Database, type Tx } from '../../database/database.js';
import { sql } from '../../database/sql.js';
import { actorOf, audit, invalid } from '../catalog/public.js';

export interface BrandFields {
  readonly schoolName: { readonly vi: string; readonly en?: string };
  readonly libraryName: { readonly vi: string; readonly en?: string };
  readonly primaryColor: string;
  readonly accentColor: string;
  readonly headingFont: 'serif' | 'sans';
  readonly corner: 'square' | 'soft' | 'round';
  readonly contact: { readonly address?: string; readonly phone?: string; readonly email?: string; readonly website?: string };
}
/** Mã ảnh ở platform.brand_image; null là dùng hình mặc định. */
export interface BrandImageKeys {
  readonly logo: string | null;
  readonly favicon: string | null;
  readonly hero: string | null;
}
type Row = BrandFields & BrandImageKeys & { version: number; status: string; publishedAt: string | null; createdBy: string | null };
const imagesOf = ({ logo, favicon, hero }: Row): BrandImageKeys => ({ logo, favicon, hero });

/** Nền và chữ mà ràng buộc brand_readable của CSDL dùng. Hai nơi phải giống nhau. */
export const ON_PRIMARY = '#ffffff';
export const ON_ACCENT = '#23181a';
export const MIN_CONTRAST = 4.5;

/** Độ tương phản WCAG 2, cùng công thức với platform.contrast() trong docs/database/schema/15-platform.sql. */
export function contrast(a: string, b: string): number {
  const luminance = (hex: string) =>
    [0, 1, 2].reduce((sum, i) => {
      const c = Number.parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
      const linear = c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      return sum + [0.2126, 0.7152, 0.0722][i]! * linear;
    }, 0);
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const fieldsOf = (row: Row): BrandFields => ({
  schoolName: row.schoolName, libraryName: row.libraryName, primaryColor: row.primaryColor, accentColor: row.accentColor,
  headingFont: row.headingFont, corner: row.corner, contact: row.contact,
});
/** Khoá lạc quan cho bản nháp: đổi mỗi khi nội dung đổi. */
const tokenOf = (row: Row) => createHash('sha256').update(JSON.stringify([row.version, fieldsOf(row)])).digest('hex').slice(0, 16);
const stale = () => new ConflictException({ code: 'conflict', message: 'Người khác vừa đổi nhận diện. Hãy tải lại để xem bản mới nhất.' });

/** Nhận diện của trường: nháp, công bố, quay lại bản cũ (docs/09, mục 9.4 và docs/17, mục 17.5). */
@Injectable()
export class BrandSettings {
  constructor(@Inject(Database) private readonly db: Database) {}

  view() {
    return this.db.transaction((tx) => this.read(tx));
  }

  saveDraft(body: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    const fields = parseBrand(body);
    return this.db.transaction(async (tx) => {
      const rows = await this.lockAll(tx);
      const draft = rows.find(({ status }) => status === 'draft');
      const basedOn = body.basedOn ?? null;
      if ((draft ? tokenOf(draft) : null) !== basedOn) throw stale();
      if (draft) {
        await tx.query(sql`
          UPDATE platform.brand
             SET school_name = ${JSON.stringify(fields.schoolName)}, library_name = ${JSON.stringify(fields.libraryName)},
                 primary_color = ${fields.primaryColor}, accent_color = ${fields.accentColor}, heading_font = ${fields.headingFont},
                 corner = ${fields.corner}, contact = ${JSON.stringify(fields.contact)}
           WHERE status = 'draft'`);
      } else {
        const version = Math.max(0, ...rows.map((row) => row.version)) + 1;
        await tx.query(sql`
          INSERT INTO platform.brand (version, school_name, library_name, primary_color, accent_color, heading_font, corner, contact, created_by)
          VALUES (${version}, ${JSON.stringify(fields.schoolName)}, ${JSON.stringify(fields.libraryName)}, ${fields.primaryColor},
                  ${fields.accentColor}, ${fields.headingFont}, ${fields.corner}, ${JSON.stringify(fields.contact)}, ${actor})`);
        await copyImages(tx);
      }
      await audit(tx, actor, 'platform.brand.save_draft', 'brand', { fields });
      return this.read(tx);
    });
  }

  /** Gắn ảnh đã vẽ lại vào bản nháp (imageId null: về hình mặc định). Chưa có nháp thì chép từ bản đang dùng. */
  setImage(body: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    const { kind, imageId } = body;
    if (kind !== 'logo' && kind !== 'favicon' && kind !== 'hero') throw invalid({ kind: 'Loại ảnh không đúng' });
    if (imageId !== null && typeof imageId !== 'string') throw invalid({ imageId: 'Thiếu mã ảnh' });
    return this.db.transaction(async (tx) => {
      const rows = await this.lockAll(tx);
      if (imageId !== null) {
        const [image] = await tx.query(sql`
          SELECT 1 FROM platform.brand_image WHERE id::text = ${imageId} AND kind = ${kind} AND state = 'done'`);
        if (!image) throw invalid({ imageId: 'Ảnh này chưa xử lý xong hoặc không đúng loại' });
      }
      if (!rows.some(({ status }) => status === 'draft')) {
        if (!rows.some(({ status }) => status === 'published')) throw new NotFoundException();
        const version = Math.max(...rows.map((row) => row.version)) + 1;
        await tx.query(sql`
          INSERT INTO platform.brand (version, school_name, library_name, primary_color, accent_color, heading_font, corner, contact, created_by)
          SELECT ${version}, school_name, library_name, primary_color, accent_color, heading_font, corner, contact, ${actor}
            FROM platform.brand WHERE status = 'published'`);
        await copyImages(tx);
      }
      await tx.query(sql`
        UPDATE platform.brand
           SET logo_key = CASE WHEN ${kind} = 'logo' THEN ${imageId} ELSE logo_key END,
               favicon_key = CASE WHEN ${kind} = 'favicon' THEN ${imageId} ELSE favicon_key END,
               hero_key = CASE WHEN ${kind} = 'hero' THEN ${imageId} ELSE hero_key END
         WHERE status = 'draft'`);
      await audit(tx, actor, 'platform.brand.set_image', 'brand', { kind, imageId });
      return this.read(tx);
    });
  }

  discardDraft(user: Principal) {
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      await this.lockAll(tx);
      const [gone] = await tx.query<{ version: number }>(sql`DELETE FROM platform.brand WHERE status = 'draft' RETURNING version`);
      if (!gone) throw new NotFoundException();
      await audit(tx, actor, 'platform.brand.discard_draft', 'brand', { version: gone.version });
      return this.read(tx);
    });
  }

  publish(body: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const rows = await this.lockAll(tx);
      const draft = rows.find(({ status }) => status === 'draft');
      if (!draft || draft.version !== body.version) throw stale();
      const problems = readability(draft);
      if (Object.keys(problems).length) throw invalid(problems);
      await tx.query(sql`UPDATE platform.brand SET status = 'archived' WHERE status = 'published'`);
      await tx.query(sql`UPDATE platform.brand SET status = 'published', published_at = now() WHERE status = 'draft'`);
      await audit(tx, actor, 'platform.brand.publish', 'brand', { version: draft.version });
      return this.read(tx);
    });
  }

  /** Dùng lại một bản đã từng công bố. Không chép ra bản mới, nên lịch sử giữ đúng số phiên bản. */
  restore(body: Record<string, unknown>, user: Principal) {
    const actor = actorOf(user);
    return this.db.transaction(async (tx) => {
      const rows = await this.lockAll(tx);
      const target = rows.find(({ version }) => version === body.version);
      if (!target || target.status === 'draft') throw invalid({ version: 'Chỉ dùng lại được bản đã từng công bố' });
      if (target.status === 'published') return this.read(tx);
      await tx.query(sql`UPDATE platform.brand SET status = 'archived' WHERE status = 'published'`);
      await tx.query(sql`UPDATE platform.brand SET status = 'published', published_at = now() WHERE version = ${target.version}`);
      await audit(tx, actor, 'platform.brand.restore', 'brand', { version: target.version });
      return this.read(tx);
    });
  }

  /** Mọi thao tác ghi khoá cả bộ, để hai người cùng công bố không chen nhau. */
  private lockAll(tx: Tx): Promise<Row[]> {
    return tx.query<Row>(sql`
      SELECT version, status, published_at AS "publishedAt", school_name AS "schoolName", library_name AS "libraryName",
             primary_color AS "primaryColor", accent_color AS "accentColor", heading_font AS "headingFont", corner, contact, logo_key AS logo, favicon_key AS favicon, hero_key AS hero,
             (SELECT full_name FROM iam.person p WHERE (p.tenant_id, p.id) = (b.tenant_id, b.created_by)) AS "createdBy"
        FROM platform.brand b ORDER BY version FOR UPDATE`);
  }

  private async read(tx: Tx) {
    const rows = await tx.query<Row>(sql`
      SELECT version, status, published_at AS "publishedAt", school_name AS "schoolName", library_name AS "libraryName",
             primary_color AS "primaryColor", accent_color AS "accentColor", heading_font AS "headingFont", corner, contact, logo_key AS logo, favicon_key AS favicon, hero_key AS hero,
             (SELECT full_name FROM iam.person p WHERE (p.tenant_id, p.id) = (b.tenant_id, b.created_by)) AS "createdBy"
        FROM platform.brand b ORDER BY version DESC LIMIT 50`);
    const published = rows.find(({ status }) => status === 'published');
    const draft = rows.find(({ status }) => status === 'draft');
    return {
      published: published ? { version: published.version, ...fieldsOf(published), images: imagesOf(published) } : null,
      draft: draft ? { version: draft.version, token: tokenOf(draft), ...fieldsOf(draft), images: imagesOf(draft), problems: readability(draft) } : null,
      history: rows
        .filter(({ status }) => status !== 'draft')
        .map(({ version, status, publishedAt, createdBy, primaryColor, accentColor, schoolName }) => ({
          version, status, publishedAt, createdBy, primaryColor, accentColor, schoolName: schoolName.vi,
        })),
      rules: { onPrimary: ON_PRIMARY, onAccent: ON_ACCENT, minContrast: MIN_CONTRAST },
    };
  }
}

/** Nháp mới giữ nguyên ảnh của bản đang dùng, nếu không công bố nháp là mất logo. */
async function copyImages(tx: Tx): Promise<void> {
  await tx.query(sql`
    UPDATE platform.brand d SET logo_key = p.logo_key, favicon_key = p.favicon_key, hero_key = p.hero_key
      FROM platform.brand p
     WHERE d.status = 'draft' AND p.status = 'published' AND p.tenant_id = d.tenant_id`);
}

/** Chỗ nào chưa đủ tương phản để công bố. Bản nháp được phép xấu. */
export function readability({ primaryColor, accentColor }: Pick<BrandFields, 'primaryColor' | 'accentColor'>): Record<string, string> {
  const problems: Record<string, string> = {};
  const say = (ratio: number) => `${ratio.toFixed(1).replace('.', ',')} : 1, cần từ 4,5 : 1`;
  const onPrimary = contrast(primaryColor, ON_PRIMARY);
  const onAccent = contrast(accentColor, ON_ACCENT);
  if (onPrimary < MIN_CONTRAST) problems.primaryColor = `Chữ trắng trên màu chính chỉ đạt ${say(onPrimary)}`;
  if (onAccent < MIN_CONTRAST) problems.accentColor = `Chữ đậm trên màu nhấn chỉ đạt ${say(onAccent)}`;
  return problems;
}

export function parseBrand(body: Record<string, unknown>): BrandFields {
  const errors: Record<string, string> = {};
  const text = (value: unknown, field: string, max: number): string | null => {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || /[\u0000<>]/.test(value)) {
      errors[field] = 'Nội dung không hợp lệ';
      return null;
    }
    const clean = value.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (clean.length > max) errors[field] = `Dài quá ${max} ký tự`;
    return clean || null;
  };
  const names = (raw: unknown, field: string) => {
    const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const vi = text(value.vi, `${field}Vi`, 200);
    if (!vi && !errors[`${field}Vi`]) errors[`${field}Vi`] = 'Bắt buộc có tên tiếng Việt';
    const en = text(value.en, `${field}En`, 200);
    return { vi: vi ?? '', ...(en && { en }) };
  };
  const color = (value: unknown, field: string) => {
    const hex = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!/^#[0-9a-f]{6}$/.test(hex)) errors[field] = 'Màu ghi dạng #rrggbb, ví dụ #6b1426';
    return hex;
  };
  const choice = <T extends string>(value: unknown, field: string, allowed: readonly T[]): T => {
    if (!allowed.includes(value as T)) errors[field] = 'Hãy chọn một mục trong danh sách';
    return value as T;
  };
  const rawContact = (body.contact && typeof body.contact === 'object' ? body.contact : {}) as Record<string, unknown>;
  const address = text(rawContact.address, 'address', 300);
  const phone = text(rawContact.phone, 'phone', 50);
  if (phone && !/^[0-9+() .-]{6,50}$/.test(phone)) errors.phone = 'Số điện thoại chỉ gồm chữ số, dấu cách và + ( ) . -';
  const email = text(rawContact.email, 'email', 200)?.toLowerCase() ?? null;
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Email chưa đúng dạng, ví dụ thuvien@truong.edu.vn';
  const website = text(rawContact.website, 'website', 200);
  if (website && !isWebsite(website)) errors.website = 'Trang web bắt đầu bằng https://';

  const fields: BrandFields = {
    schoolName: names(body.schoolName, 'schoolName'),
    libraryName: names(body.libraryName, 'libraryName'),
    primaryColor: color(body.primaryColor, 'primaryColor'),
    accentColor: color(body.accentColor, 'accentColor'),
    headingFont: choice(body.headingFont, 'headingFont', ['serif', 'sans'] as const),
    corner: choice(body.corner, 'corner', ['square', 'soft', 'round'] as const),
    contact: { ...(address && { address }), ...(phone && { phone }), ...(email && { email }), ...(website && { website }) },
  };
  if (Object.keys(errors).length) throw invalid(errors);
  return fields;
}

function isWebsite(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}
