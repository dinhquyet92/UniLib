import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool, PoolClient, QueryResultRow } from 'pg';
import type { TenantContext } from '../tenancy/tenant-context.js';
import { Sql } from './sql.js';

/** Kết nối chỉ sống trong một giao dịch của một trường. */
export class Tx {
  #client: PoolClient | null;

  constructor(
    client: PoolClient,
    readonly tenantId: string,
  ) {
    this.#client = client;
  }

  get closed(): boolean {
    return this.#client === null;
  }

  async query<R extends QueryResultRow>(statement: Sql): Promise<R[]> {
    // Sau khi giao dịch xong, kết nối có thể đã thuộc về trường khác. Mã quên
    // await hoặc giữ tx lại để dùng sau phải hỏng ở đây, không được chạy tiếp.
    if (!this.#client) throw new Error('Giao dịch đã kết thúc, không dùng lại tx được');
    if (!(statement instanceof Sql)) throw new TypeError('Chỉ nhận câu lệnh tạo bằng sql`...`');
    const result = await this.#client.query<R>(statement.text, [...statement.values]);
    return result.rows;
  }

  /** Chỉ Database gọi, trước khi COMMIT hoặc ROLLBACK. */
  close(): void {
    this.#client = null;
  }
}

/**
 * Cửa duy nhất từ mã nghiệp vụ tới CSDL. Mọi truy vấn chạy trong giao dịch đã gắn
 * trường, vì các yêu cầu của mọi trường dùng chung một bộ kết nối.
 */
export class Database {
  private readonly current = new AsyncLocalStorage<Tx>();

  constructor(
    private readonly pool: Pool,
    private readonly tenants: TenantContext,
  ) {}

  /** Lồng nhau thì dùng chung giao dịch ngoài cùng. */
  async transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const tenant = this.tenants.require(); // trước khi lấy kết nối
    const { personId } = this.tenants;

    const outer = this.current.getStore();
    if (outer && !outer.closed) {
      if (outer.tenantId !== tenant.id) {
        throw new Error('Không đổi trường giữa một giao dịch đang mở');
      }
      return fn(outer);
    }

    const client = await this.pool.connect();
    const tx = new Tx(client, tenant.id);
    let broken: Error | undefined;
    try {
      await client.query('BEGIN');
      // Tham số thứ ba là true: giá trị mất khi giao dịch kết thúc. Luôn đặt cả ba, kể
      // cả khi rỗng, để không thừa hưởng gì từ lần dùng kết nối trước.
      await client.query(
        `SELECT set_config('app.tenant_id', $1, true),
                set_config('app.person_id', $2, true),
                set_config('app.section_ids', '', true)`,
        [tenant.id, personId ?? ''],
      );
      const result = await this.current.run(tx, () => fn(tx));
      tx.close();
      await client.query('COMMIT');
      return result;
    } catch (error) {
      tx.close();
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        broken = rollbackError as Error;
      }
      throw error;
    } finally {
      client.release(broken); // có lỗi thì huỷ kết nối, không trả về bộ dùng chung
    }
  }
}
