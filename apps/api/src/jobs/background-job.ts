import 'reflect-metadata';

const JOB = Symbol('unilib:background-job');

export interface JobOptions {
  /** Tên cho người vận hành đọc trong nhật ký. Không trùng với việc khác. */
  readonly name: string;
  /** Nghỉ bao lâu giữa hai lượt. */
  readonly everyMs: number;
  /** tenant: chạy lần lượt trong ngữ cảnh từng trường đang hoạt động. global: chạy một lần, không có trường nào. */
  readonly scope: 'tenant' | 'global';
  /** Còn việc thì chạy tiếp ngay, không nghỉ: phương thức trả về số việc vừa làm (hoặc true), 0 hoặc false là hết. */
  readonly drain?: boolean;
}

export type Job = JobOptions & { readonly run: (signal: AbortSignal) => Promise<unknown> };
type JobMethod = (signal: AbortSignal) => Promise<unknown>;

/**
 * Đặt trên phương thức của một provider để worker tự chạy định kỳ; không phải khai thêm ở đâu. Mỗi việc một vòng riêng nên
 * việc chậm không bắt việc khác chờ. Có thể có nhiều worker, nên việc phải chịu được hai bản chạy cùng lúc.
 * Việc dài thì theo `signal`: worker đang tắt thì dừng sớm.
 */
export const BackgroundJob = (options: JobOptions) =>
  <T extends JobMethod>(_target: object, _key: string | symbol, descriptor: TypedPropertyDescriptor<T>): void => {
    Reflect.defineMetadata(JOB, options, descriptor.value!);
  };

/** Mọi việc nền khai trên các đối tượng này. */
export function findJobs(instances: Iterable<unknown>): Job[] {
  const jobs = new Map<string, Job>();
  for (const instance of new Set(instances)) {
    if (typeof instance !== 'object' || instance === null) continue;
    for (let type = Object.getPrototypeOf(instance); type && type !== Object.prototype; type = Object.getPrototypeOf(type)) {
      for (const { value } of Object.values(Object.getOwnPropertyDescriptors(type))) {
        const options: JobOptions | undefined = typeof value === 'function' ? Reflect.getOwnMetadata(JOB, value) : undefined;
        if (!options) continue;
        if (jobs.has(options.name)) throw new Error(`Hai việc nền cùng tên "${options.name}"`);
        jobs.set(options.name, { ...options, run: (signal) => value.call(instance, signal) });
      }
    }
  }
  return [...jobs.values()];
}
