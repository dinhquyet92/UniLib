import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { Reader, Refused } from '../../../../components/reader';
import { area, DEFAULT_LANG, isLang } from '../../../../i18n';
import { docText } from '../../../../i18n/areas/doc';
import { me } from '../../../../lib/auth';
import { documentPath } from '../../../../lib/labels';
import { readingObject, readingPosition } from '../../../../lib/reading-api';

type Props = { params: Promise<{ lang: string; id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const find = cache(readingObject);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { lang: raw, id } = await params;
  const t = area(isLang(raw) ? raw : DEFAULT_LANG, docText).page; // [lang]/layout.tsx đã chặn ngôn ngữ lạ
  const object = await find(id);
  return { title: object?.title ? t.titlePrefix(object.title) : t.titleFallback, robots: { index: false } };
}

export default async function ReaderPage({ params, searchParams }: Props) {
  const { lang: raw, id } = await params;
  const lang = isLang(raw) ? raw : DEFAULT_LANG;
  const t = area(lang, docText).page;
  // Từ kết quả tìm trong nội dung: mở ở trang khớp và tìm sẵn từ đó (docs/16).
  const { trang, tim } = await searchParams;
  const start = typeof trang === 'string' && /^\d{1,5}$/.test(trang) ? Number(trang) : null;
  const lookFor = typeof tim === 'string' && tim.trim() ? tim.trim().slice(0, 200) : null;
  const object = await find(id);
  if (!object) notFound();
  const title = object.title ?? t.removed;
  // Đọc thử khi duyệt luận văn: tài liệu chưa công bố nên chưa có trang tài liệu để quay về.
  const back = object.reviewing ? '/tai-khoan/luan-van' : object.title ? documentPath(object.instanceId, object.title, lang) : `/${lang}/tim-kiem`;
  if (!object.allow) return <Refused lang={lang} reading={object} title={title} id={id} back={back} />;
  const notes = !object.reviewing && (await me())?.kind === 'member';
  return <Reader lang={lang} notes={notes} id={id} title={title} label={object.label} back={back} page={start ?? (await readingPosition(id))} find={lookFor} />;
}
