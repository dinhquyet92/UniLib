import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { MarcEditor } from '../../../../components/marc-editor';
import { Shell } from '../../../../components/shell';
import { ApiError, callApi } from '../../../../lib/api';
import { currentHost, requireCataloger } from '../../../../lib/auth';

export const metadata: Metadata = { title: 'Sửa MARC' };

export default async function Marc({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const { user, token } = await requireCataloger(`/bien-muc/${id}/marc`);
  let marc: { version: number; text: string };
  try {
    marc = await callApi(await currentHost(), `/v1/cataloging/records/${id}/marc`, { token });
  } catch (error) {
    if (error instanceof ApiError && [400, 404].includes(error.status)) notFound();
    throw error;
  }
  return (
    <Shell user={user} at="">
      <p className="back"><a href={`/bien-muc/${id}`}>Về biểu mẫu đơn giản</a></p>
      <div className="head"><h1>Sửa MARC</h1></div>
      <MarcEditor id={id} {...marc} />
    </Shell>
  );
}
