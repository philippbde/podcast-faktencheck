import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Podcast-Faktencheck",
  description: "Podcasts mithören, gliedern und Aussagen prüfen",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="de">
      <body className="font-sans">{children}</body>
    </html>
  );
}
