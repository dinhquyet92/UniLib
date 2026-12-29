import {
  BadRequestException, Body, Controller, Get, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Put, Query, Res,
} from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { AccessModule } from '../access/public.js';
import { actorOf, invalid } from '../catalog/public.js';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import type { FeedKind } from './feed.js';
import { MyCourses } from './my-courses.js';
import { CourseReserves, isStatusFilter } from './reserves.js';
import { CourseSync } from './sync.js';
import { courseData } from './personal-data.js';

type Raw = Record<string, unknown>;
interface Reply {
  header(name: string, value: string): Reply;
  send(body: unknown): unknown;
}
const KINDS: readonly FeedKind[] = ['sections', 'enrolments', 'readings'];

/** Việc của thủ thư học liệu (docs/15, mục 15.7). Chỉ vai trò course_reserves, chỉ ở ứng dụng quản trị. */
@Controller('v1/course-reserves')
@Access({ roles: ['course_reserves'] })
class CourseReservesController {
  constructor(
    @Inject(CourseSync) private readonly sync: CourseSync,
    @Inject(CourseReserves) private readonly reserves: CourseReserves,
  ) {}

  @Post('imports/preview')
  @HttpCode(200)
  preview(@Body() data: unknown, @Query('kind') kind: unknown) {
    return this.sync.preview(kindOf(kind), fileIn(data));
  }

  /** ?kind=…&digest=…&name=…&confirm=1 kèm lại nguyên tệp đã xem trước. */
  @Post('imports')
  run(@Body() data: unknown, @Query() raw: Raw, @CurrentUser() user: Principal) {
    return this.sync.run(
      kindOf(raw.kind),
      fileIn(data),
      { digest: text(raw.digest, 'digest'), fileName: text(raw.name, 'name').normalize('NFC') || 'hoc-lieu.csv', confirm: raw.confirm === '1' },
      user,
    );
  }

  @Get('imports')
  imports() {
    return this.sync.recent();
  }

  @Get('courses')
  courses(@Query() raw: Raw) {
    const status = text(raw.status, 'status');
    if (status && !isStatusFilter(status)) throw new BadRequestException('"status" không hợp lệ');
    const page = Number(raw.page || 1);
    if (!Number.isInteger(page) || page < 1 || page > 100) throw new BadRequestException('"page" không hợp lệ');
    return this.reserves.list(text(raw.q, 'q', 100), isStatusFilter(status) ? status : null, page);
  }

  @Get('courses/:id')
  course(@Param('id', ParseUUIDPipe) id: string) {
    return this.reserves.detail(id);
  }

  @Post('courses/:id/rematch')
  @HttpCode(200)
  rematch(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.reserves.rematch(id, user);
  }

  @Put('items/:id/match')
  match(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.reserves.match(id, body ?? {}, user);
  }

  @Get('records')
  records(@Query('q') q: unknown) {
    return this.reserves.records(text(q, 'q', 200));
  }

  /** ?course=… cho một học phần; bỏ trống là mọi học phần. */
  @Get('missing')
  async missing(@Query('course') course: unknown, @Res() reply: Reply) {
    const id = text(course, 'course');
    if (id && !/^[0-9a-f-]{36}$/i.test(id)) throw new BadRequestException('"course" không hợp lệ');
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="hoc-lieu-chua-co.csv"')
      .send(await this.reserves.missing(id || null));
  }
}

/** Học liệu của chính người đang đăng nhập, trên cổng bạn đọc. */
@Controller('v1/me/courses')
class MyCoursesController {
  constructor(@Inject(MyCourses) private readonly courses: MyCourses) {}

  @Get()
  @Access('member')
  mine(@CurrentUser() user: Principal) {
    return this.courses.of(actorOf(user));
  }
}

@Module({
  imports: [AccessModule],
  controllers: [CourseReservesController, MyCoursesController],
  providers: [
    CourseSync, CourseReserves, MyCourses, courseData,
    declareWebhookEvent('vn.edu.unilib.readinglist.updated.v1', 'Học liệu của học phần thay đổi'),
  ],
  exports: [CourseSync],
})
export class CourseModule {}

function kindOf(value: unknown): FeedKind {
  if (!KINDS.includes(value as FeedKind)) throw new BadRequestException('"kind" phải là sections, enrolments hoặc readings');
  return value as FeedKind;
}

function text(value: unknown, name: string, max = 300): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > max || value.includes('\u0000')) throw new BadRequestException(`"${name}" không hợp lệ`);
  return value.trim();
}

function fileIn(data: unknown): Buffer {
  if (!Buffer.isBuffer(data) || data.length === 0) throw invalid({ file: 'Tệp trống hoặc gửi sai kiểu' });
  return data;
}
