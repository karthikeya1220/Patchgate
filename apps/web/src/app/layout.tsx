import type { Metadata } from 'next';
import './globals.css';
import { RunsSidebar } from '@/components/runs-sidebar';

export const metadata: Metadata = {
  title: 'Agent Harness Control Plane',
  description: 'Local observability dashboard for autonomous coding agent runs.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className="dark">
      <body className="flex min-h-screen bg-[#09090b] text-zinc-100 antialiased">
        <RunsSidebar />
        <main className="flex flex-1 flex-col overflow-hidden">{children}</main>
      </body>
    </html>
  );
}
