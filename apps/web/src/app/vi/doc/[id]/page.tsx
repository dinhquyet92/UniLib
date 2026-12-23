import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { Reader, Refused } from '../../../../components/reader';
import { readingObject, readingPosition } from '../../../../lib/reading-api';

type Props = { params: Promise<{ id: string }> };

const find = cache(readingObject);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const object = await find((await params).id);
  return { title: object?.title ? `Đọc: ${object.title}` : 'Đọc online', robots: { index: false } };
}

export default async function ReaderPage({ params }: Props) {
  const { id } = await params;
  const object = await find(id);
  if (!object) notFound();
  const title = object.title ?? 'Tài liệu đã gỡ';
  const back = object.title ? `/vi/tai-lieu/${object.instanceId}` : '/vi/tim-kiem';
  if (!object.allow) return <Refused reading={object} title={title} id={id} back={back} />;
  return <Reader id={id} title={title} label={object.label} back={back} page={await readingPosition(id)} />;
}
