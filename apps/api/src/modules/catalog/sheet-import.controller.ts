import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Post, Query, Res } from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { SheetImporter } from './sheet-importer.js';
import { invalid } from './support.js';

interface Reply {
  header(name: string, value: string): Reply;
  send(body: unknown): unknown;
}
type Raw = Record<string, unknown>;

/** Nhập bảng tính Excel/CSV (docs/17, mục 17.4). Hoàn tác dùng chung imports/:id/undo của nhập MARC. */
@Controller('v1/cataloging/sheet-imports')
@Access({ roles: ['cataloger'] })
export class SheetImportController {
  constructor(@Inject(SheetImporter) private readonly importer: SheetImporter) {}

  @Get('template')
  template(@Query('format') format: unknown, @Res() reply: Reply) {
    if (format !== 'xlsx' && format !== 'csv') throw new BadRequestException('"format" phải là xlsx hoặc csv');
    return reply
      .header('content-type', format === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="mau-nhap-tai-lieu.${format}"`)
      .send(this.importer.template(format));
  }

  @Post('preview')
  @HttpCode(200)
  preview(@Body() data: unknown, @CurrentUser() user: Principal) {
    return this.importer.preview(fileIn(data), user);
  }

  /** ?digest=…&name=…&numbers=2,3,7 kèm lại nguyên tệp đã xem trước. Số là số dòng trong bảng tính. */
  @Post()
  run(@Body() data: unknown, @Query() raw: Raw, @CurrentUser() user: Principal) {
    const text = (value: unknown, name: string, max = 300) => {
      if (value === undefined) return '';
      if (typeof value !== 'string' || value.length > max || value.includes('\u0000')) throw new BadRequestException(`"${name}" không hợp lệ`);
      return value.trim();
    };
    const numbers = text(raw.numbers, 'numbers', 10_000).split(',').filter(Boolean).map(Number);
    if (!numbers.every(Number.isInteger)) throw new BadRequestException('"numbers" không hợp lệ');
    return this.importer.run(
      fileIn(data),
      { digest: text(raw.digest, 'digest'), fileName: text(raw.name, 'name').normalize('NFC') || 'bang-tinh', numbers },
      user,
    );
  }
}

function fileIn(data: unknown): Buffer {
  if (!Buffer.isBuffer(data) || data.length === 0) throw invalid({ file: 'Tệp trống hoặc gửi sai kiểu' });
  return data;
}
