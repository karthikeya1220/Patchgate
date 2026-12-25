import { RunViewer } from '@/components/run-viewer';

export default async function RunDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <RunViewer runId={id} />;
}
