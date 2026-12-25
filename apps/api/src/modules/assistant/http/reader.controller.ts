import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../../auth/public.js';
import { TenantContext } from '../../../tenancy/tenant-context.js';
import { Analytics } from '../../analytics/public/record.js';
import { actorOf } from '../../catalog/public.js';
import { Assistant } from '../assistant.js';
import { Budget } from '../budget.js';
import { Readiness } from '../readiness.js';
import { AssistantCourses } from './courses.js';
import { Finder } from './find.js';
import { orRefused, type Refused, Throttle } from '../metered.js';

type Raw = Record<string, unknown>;

/** Hỏi đáp và tìm bằng câu hỏi cho thành viên trường (docs/dac-ta/assistant-ung-dung.md). Không lưu câu hỏi. */
@Controller('v1/assistant')
export class AssistantReaderController {
  constructor(
    @Inject(Assistant) private readonly assistant: Assistant,
    @Inject(Finder) private readonly finder: Finder,
    @Inject(AssistantCourses) private readonly courses: AssistantCourses,
    @Inject(Readiness) private readonly ready: Readiness,
    @Inject(Budget) private readonly budget: Budget,
    @Inject(Throttle) private readonly throttle: Throttle,
    @Inject(TenantContext) private readonly tenants: TenantContext,
    @Inject(Analytics) private readonly analytics: Analytics,
  ) {}

  @Get('me')
  @Access('member')
  async me(@CurrentUser() user: Principal) {
    const personId = actorOf(user);
    if (!(await this.ready.parts())) return { enabled: false, budget: { ok: false, reason: null }, courses: [] };
    return { enabled: true, budget: await this.budget.check(personId), courses: await this.courses.of(personId) };
  }

  @Post('ask')
  @HttpCode(200)
  @Access('member')
  async ask(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    const question = questionIn(body);
    const courseId = body?.courseId || undefined;
    if (courseId !== undefined && (typeof courseId !== 'string' || !/^[0-9a-f-]{36}$/i.test(courseId))) {
      throw new BadRequestException('"courseId" không hợp lệ');
    }
    this.take(user);
    if (courseId && (await this.ready.parts()) && (await this.courses.of(actorOf(user))).some((c) => c.id === courseId && c.off)) {
      return { status: 'refused', reason: 'course_off' } satisfies Refused;
    }
    const answer = await this.assistant.ask(question, user, courseId ? { courseId } : {});
    if (answer.status !== 'refused') await this.analytics.record({ name: 'assistant.question' });
    return answer;
  }

  @Post('find')
  @HttpCode(200)
  @Access('member')
  async find(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    const question = questionIn(body);
    this.take(user);
    const found = await orRefused(() => this.finder.find(question, user));
    if (found.status !== 'refused') await this.analytics.record({ name: 'assistant.question' });
    return found;
  }

  @Put('courses/:id')
  @Access('member')
  course(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    if (typeof body?.enabled !== 'boolean') throw new BadRequestException('"enabled" phải là true hoặc false');
    return this.courses.set(id, body.enabled, actorOf(user));
  }

  private take(user: Principal): void {
    this.throttle.take(`${this.tenants.require().id}:${actorOf(user)}`);
  }
}

function questionIn(body: Raw | undefined): string {
  const question = body?.question;
  if (typeof question !== 'string' || question.includes('\u0000')) throw new BadRequestException('Hãy nhập câu hỏi');
  return question;
}
