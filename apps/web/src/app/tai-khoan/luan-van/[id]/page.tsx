import '../luan-van.css';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { SubmissionEditor } from '../../../../components/submission-editor';
import { ApiError, callApi } from '../../../../lib/api';
import { accessToken, currentHost, me } from '../../../../lib/auth';
import { area } from '../../../../i18n';
import { luanVan } from '../../../../i18n/areas/luan-van';
import { getLang } from '../../../../i18n/server';
import type { SubmissionView } from '../../../../lib/submissions';

export async function generateMetadata(): Promise<Metadata> {
  return { title: area(await getLang(), luanVan).detailTitle };
}

export default async function Thesis({ params }: { params: Promise<{ id: string }> }) {
  const lang = await getLang();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [user, token] = await Promise.all([me(), accessToken()]);
  if (!user || !token) redirect(`/api/auth/login?ve=/tai-khoan/luan-van/${id}`);
  let view: SubmissionView;
  try {
    view = await callApi<SubmissionView>(await currentHost(), `/v1/submissions/${id}`, { token });
  } catch (error) {
    if (error instanceof ApiError && [400, 403, 404].includes(error.status)) notFound();
    throw error;
  }
  return (
    <main className="wide lv">
      <p className="lv-back"><a href="/tai-khoan/luan-van">{area(lang, luanVan).theses}</a></p>
      <SubmissionEditor initial={view} lang={lang} />
    </main>
  );
}
