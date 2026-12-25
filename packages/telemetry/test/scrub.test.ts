import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import { describe, expect, it } from 'vitest';
import { cleanAttributes, cleanName, cleanSpan } from '../src/scrub.js';

describe('Lọc dữ liệu đo đạc', () => {
  it('chỉ giữ thuộc tính trong danh sách cho phép', () => {
    expect(
      cleanAttributes({
        'http.request.method': 'GET', 'http.route': '/v1/search', 'db.query.text': 'SELECT $1',
        'url.full': 'http://a.example/vi/tim-kiem?q=bi+mat', 'url.query': 'q=bi+mat', 'url.path': '/v1/patrons/SV-1',
        'client.address': '10.0.0.1', 'user_agent.original': 'x', 'db.user': 'u', 'thuoc.tinh.moi': 'x',
      }),
    ).toEqual({ 'http.request.method': 'GET', 'http.route': '/v1/search', 'db.query.text': 'SELECT $1' });
  });

  it('tên span dựng từ mẫu đường dẫn, không giữ địa chỉ thật', () => {
    expect(cleanName('GET /vi/tim-kiem?q=bi+mat', { 'http.request.method': 'GET', 'next.route': '/vi/tim-kiem' })).toBe('GET /vi/tim-kiem');
    expect(cleanName('GET /vi/tim-kiem?q=bi+mat', { 'http.request.method': 'GET' })).toBe('GET');
    expect(cleanName('fetch GET http://kho.example/x?q=1', {})).toBe('span');
    expect(cleanName('render route (app) /vi/tai-lieu/dia-chat', { 'next.span_type': 'AppRender.getBodyResult' })).toBe('AppRender.getBodyResult');
    expect(cleanName('pg.query:SELECT unilib', {})).toBe('pg.query:SELECT unilib');
  });

  it('bỏ thông báo lỗi và chi tiết sự kiện, chỉ giữ kiểu lỗi', () => {
    const span = {
      name: 'pg.query', kind: 2, spanContext: () => ({ traceId: 'a', spanId: 'b', traceFlags: 1 }),
      startTime: [0, 0], endTime: [0, 1], duration: [0, 1], ended: true,
      status: { code: 2, message: 'duplicate key (barcode)=(DC-001)' },
      attributes: {}, links: [],
      events: [{ name: 'exception', time: [0, 0], attributes: { 'exception.type': '23505', 'exception.message': 'DC-001', 'exception.stacktrace': 'DC-001' } }],
      resource: {}, instrumentationScope: { name: 'x' }, droppedAttributesCount: 0, droppedEventsCount: 0, droppedLinksCount: 0,
    } as unknown as ReadableSpan;
    const clean = cleanSpan(span);
    expect(JSON.stringify(clean)).not.toContain('DC-001');
    expect(clean.status).toEqual({ code: 2 });
    expect(clean.events[0]!.attributes).toEqual({ 'exception.type': '23505' });
    expect(clean.spanContext().traceId).toBe('a');
  });
});
