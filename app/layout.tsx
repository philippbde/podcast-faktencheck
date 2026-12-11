import type { Metadata, Viewport } from "next";
import "./globals.css";
import { appearanceScript } from "@/lib/appearance";
import { AppearanceSync } from "@/components/ui/Appearance";

export const metadata: Metadata = {
  title: "Podcast-Faktencheck",
  description: "Podcasts mithören, gliedern und Aussagen prüfen",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f7f8" },
    { media: "(prefers-color-scheme: dark)", color: "#1e1e1f" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // Das Inline-Skript setzt Design, Transkriptbreite und Bewegung vor dem ersten Bild (kein Aufblitzen).
    <html lang="de" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: appearanceScript }} />
      </head>
      <body className="font-sans">
        <AppearanceSync />
        {children}
      </body>
    </html>
  );
}
