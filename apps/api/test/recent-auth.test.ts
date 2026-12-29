import 'reflect-metadata';
// Thao tác nhạy cảm phải đòi đăng nhập mới (docs/dac-ta/api-cong-khai.md, mục 3.9). Bật bằng STEP_UP=on; cơ chế kiểm ở audit.test.ts.
import { describe, expect, it } from 'vitest';
import { RECENT_AUTH } from '../src/auth/access.js';
import { ApiClientsController } from '../src/modules/public-api/clients.controller.js';
import { WebhookController } from '../src/modules/events/webhook.controller.js';
import { TenantAdminController } from '../src/modules/tenant-admin/tenant-admin.module.js';

const needs = (controller: { prototype: object }, method: string) =>
  Reflect.getMetadata(RECENT_AUTH, (controller.prototype as Record<string, object>)[method]!) === true;

describe('@RecentAuth', () => {
  it('cấp hay thu vai trò, đổi cấu hình đăng nhập, khai máy, đổi nơi nhận webhook đều đòi đăng nhập mới', () => {
    expect([['grant', 'revoke', 'loginSave'].map((m) => needs(TenantAdminController, m))]).toEqual([[true, true, true]]);
    expect(['create', 'update', 'remove', 'rotate'].map((m) => needs(WebhookController, m))).toEqual([true, true, true, true]);
    expect(['create', 'update', 'remove'].map((m) => needs(ApiClientsController, m))).toEqual([true, true, true]);
  });

  it('thao tác đọc và gửi thử không đòi', () => {
    expect(['list', 'ping'].map((m) => needs(WebhookController, m))).toEqual([false, false]);
    expect(needs(TenantAdminController, 'loginView')).toBe(false);
  });
});
