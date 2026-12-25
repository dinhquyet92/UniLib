// Như apps/api/test/global-setup.ts, nhưng API và worker nối qua một PgBouncer chạy bằng Docker.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { schemaSql } from '../../scripts/db.mjs';
import { generate } from '../../scripts/gen-registry.mjs';

declare module 'vitest' {
  export interface ProvidedContext {
    adminUrl: string;
    appUrl: string;
    workerUrl: string;
    /** Qua PgBouncer, pool phía sau đúng 1 kết nối: hai client chắc chắn dùng chung nó. */
    probeUrl: string;
    /** Qua PgBouncer bằng tài khoản không chạy timeouts.sql. */
    bareUrl: string;
    poolSize: number;
  }
}

const IMAGE = process.env.PGB_IMAGE ?? 'edoburu/pgbouncer:v1.26.2-p0';
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

export default async function setup(project: TestProject) {
  generate('api');
  const serverUrl = new URL(process.env.TEST_ADMIN_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres');
  const port = Number(process.env.PGB_PORT ?? 6440);
  const poolSize = Number(process.env.PGB_POOL_SIZE ?? 2);
  const name = `unilib_pgb_${randomBytes(4).toString('hex')}`;
  const password = randomBytes(12).toString('hex');
  const roles = [name, `${name}_w`, `${name}_n`];
  const folder = mkdtempSync(join(tmpdir(), 'unilib-pgb-'));
  const server = new pg.Client({ connectionString: serverUrl.href });
  await server.connect();

  const teardown = async () => {
    try {
      docker('rm', '-f', name);
    } catch {
      // chưa kịp chạy
    }
    await server.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await server.query(`DROP ROLE IF EXISTS ${roles.join(', ')}`);
    await server.end();
    rmSync(folder, { recursive: true, force: true });
  };

  try {
    await server.query(`CREATE DATABASE ${name}`);
    const adminUrl = new URL(serverUrl);
    adminUrl.pathname = `/${name}`;
    const admin = new pg.Client({ connectionString: adminUrl.href });
    await admin.connect();
    await admin.query(schemaSql());
    for (const [role, group] of [[name, 'unilib_app'], [`${name}_w`, 'unilib_worker'], [`${name}_n`, 'unilib_app']]) {
      await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}' IN ROLE ${group}`);
    }
    await admin.end();
    // Đúng tệp dùng khi cài thật. psql thay :"api", :"worker".
    execFileSync('psql', ['-Xq', '-d', adminUrl.href, '-v', `api=${name}`, '-v', `worker=${name}_w`, '-f', here('./timeouts.sql')]);

    const secrets = await server.query('SELECT rolname, rolpassword FROM pg_authid WHERE rolname = ANY($1)', [roles]);
    const userlist = secrets.rows.map((r) => `"${r.rolname}" "${r.rolpassword}"\n`).join('');
    const backend = `host=${serverUrl.hostname} port=${serverUrl.port || 5432}`;
    const ini = readFileSync(here('./pgbouncer.ini'), 'utf8')
      .replace(/^\* = .*$/m, `${name}_probe = ${backend} dbname=${name} pool_size=1\n* = ${backend}`)
      .replace(/^listen_port = .*$/m, `listen_port = ${port}`)
      .replace(/^default_pool_size = .*$/m, `default_pool_size = ${poolSize}`)
      .replace(/^auth_file = .*$/m, 'auth_file = /cau-hinh/userlist.txt');
    writeFileSync(join(folder, 'pgbouncer.ini'), ini);
    writeFileSync(join(folder, 'userlist.txt'), userlist);
    chmodSync(folder, 0o755); // tiến trình trong container chạy bằng tài khoản khác
    docker('run', '-d', '--name', name, '--network', 'host', '-v', `${folder}:/cau-hinh:ro`, '--entrypoint', 'pgbouncer', IMAGE, '/cau-hinh/pgbouncer.ini');

    const through = (role: string, database = name) => {
      const url = new URL(adminUrl);
      url.host = `127.0.0.1:${port}`;
      url.username = role;
      url.password = password;
      url.pathname = `/${database}`;
      return url.href;
    };
    await ready(through(name), name);

    project.provide('adminUrl', adminUrl.href);
    project.provide('appUrl', through(name));
    project.provide('workerUrl', through(`${name}_w`));
    project.provide('probeUrl', through(name, `${name}_probe`));
    project.provide('bareUrl', through(`${name}_n`));
    project.provide('poolSize', poolSize);
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}

async function ready(url: string, container: string) {
  for (let attempt = 1; ; attempt++) {
    const client = new pg.Client({ connectionString: url });
    try {
      await client.connect();
      await client.query('SELECT 1');
      await client.end();
      return;
    } catch (error) {
      await client.end().catch(() => {});
      if (attempt === 25) throw new Error(`PgBouncer không sẵn sàng: ${(error as Error).message}\n${docker('logs', container)}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}
