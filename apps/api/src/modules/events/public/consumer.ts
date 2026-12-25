import 'reflect-metadata';
import type { DomainEvent } from '@unilib/contracts/event';

const CONSUMER = Symbol('unilib:event-consumer');
const PATTERN = /^vn\.edu\.unilib\.([a-z_]+|\*)\.([a-z_]+|\*)\.v([1-9]\d*|\*)$/;

export interface EventConsumerOptions {
  /** Ghi vào platform.inbox để khử trùng lặp, nên đặt rồi thì đừng đổi: đổi là sự kiện đang chờ bị xử lý lại. */
  readonly name: string;
  /** Loại sự kiện, `*` thay cho một phần, `v*` là mọi phiên bản: 'vn.edu.unilib.loan.*.v1'. */
  readonly types: readonly [string, ...string[]];
}

export interface Consumer {
  readonly name: string;
  readonly accepts: (type: string) => boolean;
  readonly handle: (event: DomainEvent) => Promise<unknown>;
}

/**
 * Đặt trên phương thức của một provider để nhận sự kiện nghiệp vụ; không phải khai thêm ở đâu (docs/dac-ta/events.md).
 * Phương thức chạy trong ngữ cảnh của trường và trong một giao dịch: Database.transaction() bên trong dùng chung giao dịch
 * đó, nên lỗi thì mọi thứ đã ghi được huỷ và sự kiện được giao lại sau. Vì vậy chỉ ghi CSDL ở đây. Việc gọi ra ngoài (gửi
 * thư, webhook) thì ghi một dòng chờ rồi để @BackgroundJob gửi: gọi ngay sẽ giữ giao dịch và có thể gửi hai lần.
 */
export const EventConsumer = (options: EventConsumerOptions) => {
  const odd = options.types.filter((type) => !PATTERN.test(type));
  if (odd.length) throw new Error(`Loại sự kiện của "${options.name}" phải có dạng vn.edu.unilib.loan.created.v1: ${odd.join(', ')}`);
  return <T extends (event: never) => Promise<unknown>>(_target: object, _key: string | symbol, descriptor: TypedPropertyDescriptor<T>): void => {
    Reflect.defineMetadata(CONSUMER, options, descriptor.value!);
  };
};

/** Consumer khai ở phương thức này, nếu có. */
export function consumerOf(instance: object, method: (event: DomainEvent) => Promise<unknown>): Consumer | null {
  const options: EventConsumerOptions | undefined = Reflect.getMetadata(CONSUMER, method);
  if (!options) return null;
  const patterns = options.types.map((type) => type.split('.'));
  return {
    name: options.name,
    accepts: (type) => {
      const parts = type.split('.');
      return patterns.some((pattern) => pattern.length === parts.length && pattern.every((part, i) => part === '*' || part === 'v*' || part === parts[i]));
    },
    handle: (event) => method.call(instance, event),
  };
}
