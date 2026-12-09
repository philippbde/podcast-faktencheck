import { SessionShell } from "@/components/SessionShell";

export default async function SessionLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SessionShell sessionId={id}>{children}</SessionShell>;
}
