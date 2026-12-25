/** Một sự kiện nghiệp vụ như bên nhận thấy, tên trường theo CloudEvents (docs/04-tich-hop.md, mục 4.6). */
export interface DomainEvent<Type extends string = string, Data = Readonly<Record<string, unknown>>> {
  /** Khử trùng lặp theo mã này: một sự kiện có thể tới hơn một lần. */
  readonly id: string;
  /** vn.edu.unilib.<danh từ>.<động từ>.v<số> */
  readonly type: Type;
  /** Đối tượng, ví dụ loans/<mã lượt mượn>. */
  readonly subject: string;
  /** Lúc việc xảy ra. Sự kiện không bảo đảm tới đúng thứ tự, nên bên nhận so trường này. */
  readonly time: string;
  readonly data: Data;
}

/**
 * Sự kiện lấy từ bảng kiểu của một module, ví dụ EventOf<CirculationEvents>. Nhiều loại thì thành union, kiểm `type` là
 * biết `data` có gì.
 */
export type EventOf<Events, Type extends keyof Events & string = keyof Events & string> = {
  [T in Type]: DomainEvent<T, Readonly<Events[T]>>;
}[Type];
