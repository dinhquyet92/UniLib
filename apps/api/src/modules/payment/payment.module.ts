import { Body, Controller, Get, HttpCode, Inject, Module, Param, Post, Put, Query } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { Database } from '../../database/database.js';
import { invalid } from '../catalog/public.js';
import { CirculationDeskModule } from '../circulation/public.js';
import { ClearancePort } from '../circulation/public/clearance.js';
import { LedgerPort } from '../circulation/public/ledger.js';
import { declareFeature, Features } from '../events/public/features.js';
import { declareWebhookEvent } from '../events/public/webhooks.js';
import { PaymentGateway, PaymentIntake } from './public/gateway.js';
import { Reconciliation } from './reconcile.js';
import { FEATURE, PaymentSettings } from './settings.js';
import { vietQrGateway } from './vietqr.js';
import { paymentData } from './personal-data.js';

type Raw = Record<string, unknown>;
const CASHIER = { roles: ['cashier'] } as const;

@Controller('v1/payments')
class PaymentController {
  constructor(
    @Inject(PaymentSettings) private readonly settings: PaymentSettings,
    @Inject(Reconciliation) private readonly reconciliation: Reconciliation,
  ) {}

  @Get('me')
  @Access('member')
  mine(@CurrentUser() user: Principal) {
    return this.settings.mine(user.person!.id);
  }

  @Get('account')
  @Access({ roles: ['cashier', 'tenant_admin'] })
  async account() {
    return { account: await this.settings.account(), format: await this.settings.format() };
  }

  // Người chọn nơi nhận tiền (quản trị trường) không phải người ghi sổ (thu ngân).
  @Put('account')
  @Access({ roles: ['tenant_admin'] })
  saveAccount(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.settings.saveAccount(body ?? {}, user.person!.id);
  }

  @Put('format')
  @Access(CASHIER)
  saveFormat(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.settings.saveFormat(body ?? {}, user.person!.id);
  }

  @Post('statements')
  @HttpCode(200)
  @Access(CASHIER)
  statement(@Body() data: unknown, @Query('dry') dry: string | undefined, @CurrentUser() user: Principal) {
    if (!Buffer.isBuffer(data) || data.length === 0) throw invalid({ file: 'Tệp trống hoặc gửi sai kiểu' });
    return this.reconciliation.importStatement(data, dry === '1', user.person!.id);
  }

  @Get('transactions')
  @Access(CASHIER)
  list() {
    return this.reconciliation.list();
  }

  @Post('transactions/:id/assign')
  @HttpCode(200)
  @Access(CASHIER)
  assign(@Param('id') id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.reconciliation.assign(id, body?.patronCode, user.person!.id);
  }

  @Post('transactions/:id/ignore')
  @HttpCode(200)
  @Access(CASHIER)
  ignore(@Param('id') id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.reconciliation.ignore(id, body?.note, user.person!.id);
  }

  @Post('transactions/:id/excess')
  @HttpCode(200)
  @Access(CASHIER)
  excess(@Param('id') id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.reconciliation.settleExcess(id, body?.note, user.person!.id);
  }
}

/** Thu phí bằng chuyển khoản (docs/dac-ta/payment.md). Sổ phí thuộc mượn trả, chỉ ghi qua LedgerPort. */
@Module({
  imports: [CirculationDeskModule],
  controllers: [PaymentController],
  providers: [
    paymentData,
    declareFeature(FEATURE, 'Nộp phí bằng chuyển khoản', 'Bạn đọc thấy mã VietQR ở trang tài khoản để nộp phí. Cần khai tài khoản nhận tiền và có thu ngân đối soát sao kê.'),
    declareWebhookEvent('vn.edu.unilib.payment.received.v1', 'Nhận tiền phí qua chuyển khoản'),
    declareWebhookEvent('vn.edu.unilib.payment.reconciled.v1', 'Đối soát xong một sao kê'),
    { provide: PaymentGateway, useValue: vietQrGateway },
    {
      provide: PaymentSettings, inject: [Database, Features, ClearancePort, PaymentGateway],
      useFactory: (...args: ConstructorParameters<typeof PaymentSettings>) => new PaymentSettings(...args),
    },
    {
      provide: Reconciliation, inject: [Database, PaymentSettings, LedgerPort, ClearancePort],
      useFactory: (...args: ConstructorParameters<typeof Reconciliation>) => new Reconciliation(...args),
    },
    { provide: PaymentIntake, useExisting: Reconciliation },
  ],
  exports: [PaymentGateway, PaymentIntake],
})
export class PaymentModule {}
