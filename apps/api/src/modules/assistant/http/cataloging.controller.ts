import { Body, Controller, HttpCode, Inject, Post } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../../auth/public.js';
import { TenantContext } from '../../../tenancy/tenant-context.js';
import { actorOf } from '../../catalog/public.js';
import { orRefused, Throttle } from '../metered.js';
import { CatalogSuggester } from './suggest.js';

@Controller('v1/assistant/cataloging')
@Access({ roles: ['cataloger'] })
export class AssistantCatalogingController {
  constructor(
    @Inject(CatalogSuggester) private readonly suggester: CatalogSuggester,
    @Inject(Throttle) private readonly throttle: Throttle,
    @Inject(TenantContext) private readonly tenants: TenantContext,
  ) {}

  @Post('suggest')
  @HttpCode(200)
  suggest(@Body() body: Record<string, unknown> | undefined, @CurrentUser() user: Principal) {
    const personId = actorOf(user);
    this.throttle.take(`${this.tenants.require().id}:${personId}`);
    return orRefused(() => this.suggester.suggest(body ?? {}, personId));
  }
}
