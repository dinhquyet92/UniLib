import { Body, Controller, Get, HttpCode, Inject, Param, ParseIntPipe, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { invalid } from '../catalog/public.js';
import { RESTRICTED } from './restrictions.js';
import { MANAGER, type SubmissionState, Submissions } from './submissions.js';
import { Uploads } from './uploads.js';

type Raw = Record<string, unknown>;
const STATES: readonly SubmissionState[] = [
  'draft', 'submitted', 'advisor_review', 'unit_review', 'library_review', 'changes_requested', 'approved', 'published', 'rejected',
];

/** Cổng bạn đọc: người nộp và giảng viên hướng dẫn (docs/13, mục 13.4). Ai liên quan tới bản nộp nào xét trong Submissions. */
@Controller('v1/submissions')
@Access('member')
export class SubmissionsController {
  constructor(
    @Inject(Submissions) private readonly submissions: Submissions,
    @Inject(Uploads) private readonly uploads: Uploads,
  ) {}

  @Get('targets')
  targets() {
    return this.submissions.targets();
  }

  /** Có phải hỏi bí mật nhà nước trước khi soạn không (docs/dac-ta/phap-ly-vn.md, mục 3.6). */
  @Get('start')
  start() {
    return this.submissions.start();
  }

  @Get('mine')
  mine(@CurrentUser() user: Principal) {
    return this.submissions.mine(user);
  }

  @Post()
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.create(body ?? {}, user);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.submissions.get(id, user);
  }

  @Put(':id')
  save(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.save(id, body ?? {}, user);
  }

  @Post(':id/uploads')
  upload(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.upload(id, body ?? {}, user);
  }

  @Post(':id/submit')
  @HttpCode(200)
  submit(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.submit(id, body ?? {}, user);
  }

  @Post(':id/advisor')
  @HttpCode(200)
  advise(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.advise(id, body ?? {}, user);
  }

  /** Người nộp đề nghị hạn chế công bố; giảng viên hướng dẫn xác nhận; thư viện quyết ở v1/repository/restrictions. */
  @Post(':id/restriction')
  @HttpCode(200)
  propose(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.proposeRestriction(id, body ?? {}, user);
  }

  @Post(':id/restriction/cancel')
  @HttpCode(200)
  cancelProposal(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.submissions.cancelRestriction(id, user);
  }

  @Post(':id/restriction/confirm')
  @HttpCode(200)
  confirmProposal(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.confirmRestriction(id, body ?? {}, user);
  }

  @Put('uploads/:id/parts/:n')
  async receive(@Param('id', ParseUUIDPipe) id: string, @Param('n', ParseIntPipe) n: number, @Body() data: unknown, @CurrentUser() user: Principal) {
    const by = await this.submissions.uploader(id, user, true);
    if (!Buffer.isBuffer(data) || n < 1) throw invalid({ file: 'Phần tệp trống hoặc gửi sai kiểu' });
    return this.uploads.receive(id, n, data, by);
  }

  @Post('uploads/:id/finish')
  @HttpCode(200)
  async finish(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.uploads.finish(id, await this.submissions.uploader(id, user, true));
  }

  /** Huỷ lượt đang gửi, hoặc cất lời báo của tệp bị từ chối. */
  @Post('uploads/:id/cancel')
  @HttpCode(200)
  async cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.uploads.cancel(id, await this.submissions.uploader(id, user, false));
  }
}

/** Thủ thư kho số, trong ứng dụng quản trị. */
@Controller('v1/repository/submissions')
@Access({ roles: [MANAGER] })
export class LibrarySubmissionsController {
  constructor(@Inject(Submissions) private readonly submissions: Submissions) {}

  @Get()
  queue(@Query('state') state: string | undefined, @CurrentUser() user: Principal) {
    if (state === 'all') return this.submissions.queue(null, user);
    const wanted = (state ?? 'library_review') as SubmissionState;
    if (!STATES.includes(wanted)) throw invalid({ state: 'Trạng thái không đúng' });
    return this.submissions.queue(wanted, user);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.submissions.getForLibrary(id, user);
  }

  @Put(':id/admission-notice')
  admissionNotice(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.setAdmissionNotice(id, body ?? {}, user);
  }

  @Put(':id')
  correct(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.correct(id, body ?? {}, user);
  }

  @Post(':id/decision')
  @HttpCode(200)
  decide(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.decide(id, body ?? {}, user);
  }

  @Post(':id/similarity')
  @HttpCode(200)
  similarity(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.recordSimilarity(id, body ?? {}, user);
  }

  /** Tài liệu hạn chế thì chỉ người có repository_restricted đọc thử được, kể cả khi người đó không phải thủ thư kho số. */
  @Post(':id/preview')
  @HttpCode(200)
  @Access({ roles: [MANAGER, RESTRICTED] })
  preview(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.submissions.preview(id, user);
  }

  @Post(':id/publish')
  @HttpCode(200)
  publish(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.submissions.publish(id, body ?? {}, user);
  }
}
