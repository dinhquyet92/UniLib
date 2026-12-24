import { ApiError, callApi } from '../../../../lib/api';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const FORMATS = {
  bibtex: { type: 'application/x-bibtex; charset=utf-8', extension: 'bib' },
  ris: { type: 'application/x-research-info-systems; charset=utf-8', extension: 'ris' },
} as const;

/** Tải trích dẫn BibTeX hoặc RIS để mở bằng Zotero, EndNote, Mendeley (docs/17, mục 17.3). */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const format = new URL(request.url).searchParams.get('dinh-dang');
  if (!UUID.test(id) || (format !== 'bibtex' && format !== 'ris')) return new Response('Không có trích dẫn này', { status: 404 });
  try {
    const cited = await callApi<{ bibtex: string; ris: string }>(request.headers.get('host') ?? '', `/v1/instances/${id}/cite`);
    const { type, extension } = FORMATS[format];
    return new Response(cited[format], {
      headers: {
        'content-type': type,
        'content-disposition': `attachment; filename="trich-dan-${id.slice(0, 8)}.${extension}"`,
        'cache-control': 'private, max-age=300',
      },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return new Response('Không có trích dẫn này', { status: 404 });
    throw error;
  }
}
