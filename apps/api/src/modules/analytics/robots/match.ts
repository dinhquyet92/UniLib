import { ROBOT_PATTERNS } from './list.js';

const REMEMBERED = 1_000;
const MAX_LENGTH = 512;

const compiled = ROBOT_PATTERNS.map((pattern) => new RegExp(pattern, 'i'));
const known = new Map<string, boolean>();

/**
 * User-agent có trong danh sách robot của COUNTER. Không gửi user-agent cũng là robot, theo đúng mẫu `^.?$` của danh sách.
 * Nhớ kết quả vì cùng một trình duyệt gọi nhiều lần mà danh sách có hơn 300 mẫu; user-agent do bên ngoài gửi nên phải có trần.
 */
export function isRobot(userAgent: string | null): boolean {
  const agent = (userAgent ?? '').slice(0, MAX_LENGTH);
  let robot = known.get(agent);
  if (robot === undefined) {
    robot = compiled.some((pattern) => pattern.test(agent));
    if (known.size >= REMEMBERED) known.clear();
    known.set(agent, robot);
  }
  return robot;
}
