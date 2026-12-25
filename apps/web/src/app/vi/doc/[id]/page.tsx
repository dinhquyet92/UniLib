import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { Reader, Refused } from '../../../../components/reader';
import { me } from '../../../../lib/auth';
import { readingObject, readingPosition } from '../../../../lib/reading-api';

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const find = cache(readingObject);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const object = await find((await params).id);
  return { title: object?.title ? `Đọc: ${object.title}` : 'Đọc online', robots: { index: false } };
}

export default async function ReaderPage({ params, searchParams }: Props) {
  const { id } = await params;
  // Từ kết quả tìm trong nội dung: mở ở trang khớp và tìm sẵn từ đó (docs/16).
  const { trang, tim } = await searchParams;
  const start = typeof trang === 'string' && /^\d{1,5}$/.test(trang) ? Number(trang) : null;
  const lookFor = typeof tim === 'string' && tim.trim() ? tim.trim().slice(0, 200) : null;
  const object = await find(id);
  if (!object) notFound();
  const title = object.title ?? 'Tài liệu đã gỡ';
  // Đọc thử khi duyệt luận văn: tài liệu chưa công bố nên chưa có trang tài liệu để quay về.
  const back = object.reviewing ? '/tai-khoan/luan-van' : object.title ? `/vi/tai-lieu/${object.instanceId}` : '/vi/tim-kiem';
  if (!object.allow) return <Refused reading={object} title={title} id={id} back={back} />;
  const notes = !object.reviewing && (await me())?.kind === 'member';
  return <Reader notes={notes} id={id} title={title} label={object.label} back={back} page={start ?? (await readingPosition(id))} find={lookFor} />;
}
