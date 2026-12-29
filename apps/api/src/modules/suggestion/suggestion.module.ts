import { Body, Controller, Get, Header, HttpCode, Inject, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { Features } from '../events/public/features.js';
import { Notifier } from '../notification/public/notify.js';
import { SuggestionConsumers } from './consumers.js';
import type { Raw } from './input.js';
import { Suggestions } from './suggestions.js';
import { TEMPLATES } from './templates.js';
import { suggestionPersonalData } from './personal-data.js';

/** Bạn đọc và giảng viên đề nghị mua. Chỉ chính người đó đọc được đề nghị của mình (RLS). */
@Controller('v1/suggestions')
@Access('member')
class SuggestionController {
  constructor(@Inject(Suggestions) private readonly suggestions: Suggestions) {}

  @Get()
  @Header('cache-control', 'no-store')
  mine(@CurrentUser() user: Principal) {
    return this.suggestions.mine(user);
  }

  // Đặt trước ':id/...' không cần: chỉ có POST ở đó, còn GET này là đường tĩnh.
  @Get('check')
  @Header('cache-control', 'no-store')
  check(@Query() query: Raw, @CurrentUser() user: Principal) {
    return this.suggestions.check(user, query);
  }

  @Post()
  submit(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.suggestions.submit(user, body ?? {});
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  withdraw(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.suggestions.withdraw(user, id);
  }
}

/** Hàng chờ của thủ thư bổ sung. */
@Controller('v1/suggestion-queue')
@Access({ roles: ['acquisitions'] })
class SuggestionQueueController {
  constructor(@Inject(Suggestions) private readonly suggestions: Suggestions) {}

  @Get()
  @Header('cache-control', 'no-store')
  queue() {
    return this.suggestions.queue();
  }

  @Post(':id/accept')
  @HttpCode(200)
  accept(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.suggestions.accept(id, user, body ?? {});
  }

  @Post(':id/decline')
  @HttpCode(200)
  decline(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.suggestions.decline(id, user, body ?? {});
  }

  @Post(':id/duplicate')
  @HttpCode(200)
  duplicate(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.suggestions.duplicate(id, user, body ?? {});
  }
}

/** Đề nghị mua của bạn đọc (docs/dac-ta/serials-bo-sung.md, mục 3.5). Dùng cờ `acquisitions` của module acquisition. */
@Module({
  controllers: [SuggestionController, SuggestionQueueController],
  providers: [
    ...TEMPLATES,
    SuggestionConsumers,
    suggestionPersonalData,
    {
      provide: Suggestions, inject: [Database, Features, Notifier],
      useFactory: (db: Database, features: Features, notifier: Notifier) => new Suggestions(db, features, notifier),
    },
  ],
})
export class SuggestionModule {}
