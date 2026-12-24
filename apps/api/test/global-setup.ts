import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { generate } from '../../../scripts/gen-registry.mjs';

declare module 'vitest' {
  export interface ProvidedContext {
    adminUrl: string;
    appUrl: string;
    workerUrl: string;
  }
}

/** Mỗi lần chạy tạo một CSDL riêng từ đúng schema.sql của thiết kế, rồi xoá. */
export default async function setup(project: TestProject) {
  generate('api'); // chạy vitest trực tiếp cũng có danh sách module mới nhất
  const serverUrl = process.env.TEST_ADMIN_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres';
  const name = `unilib_test_${randomBytes(4).toString('hex')}`;
  const password = randomBytes(12).toString('hex');

  const server = new pg.Client({ connectionString: serverUrl });
  await server.connect();
  await server.query(`CREATE DATABASE ${name}`);

  const adminUrl = new URL(serverUrl);
  adminUrl.pathname = `/${name}`;
  const admin = new pg.Client({ connectionString: adminUrl.href });
  await admin.connect();
  await admin.query(await readFile(new URL('../../../docs/database/schema.sql', import.meta.url), 'utf8'));
  await admin.query(`CREATE ROLE ${name} LOGIN PASSWORD '${password}' IN ROLE unilib_app`);
  await admin.query(`CREATE ROLE ${name}_w LOGIN PASSWORD '${password}' IN ROLE unilib_worker`);
  await admin.end();

  const appUrl = new URL(adminUrl);
  appUrl.username = name;
  appUrl.password = password;
  project.provide('adminUrl', adminUrl.href);
  project.provide('appUrl', appUrl.href);
  appUrl.username = `${name}_w`;
  project.provide('workerUrl', appUrl.href);

  return async () => {
    await server.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await server.query(`DROP ROLE ${name}, ${name}_w`);
    await server.end();
  };
}
