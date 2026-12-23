import {
  BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query, Res,
} from '@nestjs/common';
import { Access, CurrentUser, type Principal } from '../../auth/public.js';
import { CatalogingService, VISIBILITIES, type Visibility } from './cataloging.service.js';
import { ItemEditor } from './item-editor.js';
import { toIso2709 } from './marc/iso2709.js';
import { toMarcXml } from './marc/marcxml.js';
import { MarcError, type MarcRecord } from './marc/record.js';
import { MarcImporter } from './marc-importer.js';
import { SruClient } from './sru-client.js';
import { invalid } from './support.js';

type Raw = Record<string, unknown>;
interface Reply {
  header(name: string, value: string): Reply;
  send(body: unknown): unknown;
}
const PAGE_SIZE = 25;
const MAX_EXPORT = 5_000;

/** Mọi việc của biên mục viên. Vai trò xét ở đây; phạm vi cơ sở xét trong ItemEditor. */
@Controller('v1/cataloging')
@Access({ roles: ['cataloger'] })
export class CatalogingController {
  constructor(
    @Inject(CatalogingService) private readonly records: CatalogingService,
    @Inject(ItemEditor) private readonly items: ItemEditor,
    @Inject(MarcImporter) private readonly importer: MarcImporter,
    @Inject(SruClient) private readonly sru: SruClient,
  ) {}

  @Get('records')
  list(@Query() raw: Raw) {
    const page = Number(raw.page || 1);
    if (!Number.isInteger(page) || page < 1 || page > 400) throw new BadRequestException('"page" không hợp lệ');
    return this.records.list({ ...filter(raw), page, pageSize: PAGE_SIZE });
  }

  @Post('records')
  create(@Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.records.create(body ?? {}, user);
  }

  @Get('records/:id')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.records.get(id, user);
  }

  @Put('records/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.records.update(id, body ?? {}, user);
  }

  @Put('records/:id/visibility')
  visibility(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.records.setVisibility(id, body ?? {}, user);
  }

  @Get('records/:id/history')
  history(@Param('id', ParseUUIDPipe) id: string) {
    return this.records.history(id);
  }

  @Get('records/:id/marc')
  async marc(@Param('id', ParseUUIDPipe) id: string) {
    const { version, text } = await this.records.marcOf(id);
    return { version, text };
  }

  @Put('records/:id/marc')
  updateMarc(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.records.updateMarc(id, body ?? {}, user);
  }

  @Get('records/:id/export')
  async exportOne(@Param('id', ParseUUIDPipe) id: string, @Query('format') format: unknown, @Res() reply: Reply) {
    return download(reply, [(await this.records.marcOf(id)).record], format);
  }

  @Get('export')
  async exportMany(@Query() raw: Raw, @Res() reply: Reply) {
    const { q, status } = filter(raw);
    const found = await this.records.exportMany(q, status, MAX_EXPORT);
    if (!found) throw new BadRequestException(`Mỗi lần xuất tối đa ${MAX_EXPORT.toLocaleString('vi')} biểu ghi. Hãy lọc bớt.`);
    return download(reply, found, raw.format);
  }

  @Post('records/:id/items')
  addItems(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.items.add(id, body ?? {}, user);
  }

  @Put('items/:id')
  updateItem(@Param('id', ParseUUIDPipe) id: string, @Body() body: Raw | undefined, @CurrentUser() user: Principal) {
    return this.items.update(id, body ?? {}, user);
  }

  @Get('libraries')
  libraries(@CurrentUser() user: Principal) {
    return this.items.libraries(user);
  }

  @Get('subjects')
  subjects(@Query('q') q: unknown) {
    return this.records.subjects(shortText(q, 'q'));
  }

  @Get('sources')
  sources() {
    return this.sru.names();
  }

  @Get('sources/search')
  searchSources(@Query('isbn') isbn: unknown) {
    return this.sru.byIsbn(shortText(isbn, 'isbn'));
  }

  @Get('imports')
  imports() {
    return this.importer.recent();
  }

  @Post('imports/preview')
  @HttpCode(200)
  preview(@Body() data: unknown) {
    return this.importer.preview(fileIn(data));
  }

  /** ?digest=…&name=…&numbers=1,2,5 kèm lại nguyên tệp đã xem trước. */
  @Post('imports')
  import(@Body() data: unknown, @Query() raw: Raw, @CurrentUser() user: Principal) {
    const numbers = shortText(raw.numbers, 'numbers', 10_000).split(',').filter(Boolean).map(Number);
    return this.importer.run(
      fileIn(data),
      { digest: shortText(raw.digest, 'digest'), fileName: shortText(raw.name, 'name').normalize('NFC') || 'marc', numbers },
      user,
    );
  }

  @Post('imports/:id/undo')
  @HttpCode(200)
  undo(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: Principal) {
    return this.importer.undo(id, user);
  }
}

function shortText(value: unknown, name: string, max = 300): string {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > max || value.includes('\u0000')) throw new BadRequestException(`"${name}" không hợp lệ`);
  return value.trim();
}

function filter(raw: Raw): { q: string; status: Visibility | null } {
  const status = shortText(raw.status, 'status') || null;
  if (status !== null && !VISIBILITIES.includes(status as Visibility)) throw new BadRequestException('"status" không hợp lệ');
  return { q: shortText(raw.q, 'q', 200), status: status as Visibility | null };
}

function fileIn(data: unknown): Buffer {
  if (!Buffer.isBuffer(data) || data.length === 0) throw invalid({ file: 'Tệp trống hoặc gửi sai kiểu' });
  return data;
}

function download(reply: Reply, records: readonly MarcRecord[], format: unknown) {
  const xml = format === 'marcxml';
  if (!xml && format !== 'iso2709') throw new BadRequestException('"format" phải là marcxml hoặc iso2709');
  let body: string | Buffer;
  try {
    body = xml ? toMarcXml(records) : Buffer.concat(records.map(toIso2709));
  } catch (error) {
    if (error instanceof MarcError) throw invalid({ format: error.message });
    throw error;
  }
  return reply
    .header('content-type', xml ? 'application/marcxml+xml; charset=utf-8' : 'application/marc')
    .header('content-disposition', `attachment; filename="unilib.${xml ? 'xml' : 'mrc'}"`)
    .send(body);
}
