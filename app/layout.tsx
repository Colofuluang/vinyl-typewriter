import type { Metadata } from "next";
import { Analytics } from "@vercel/analytics/next";
import "./globals.css";

export const metadata: Metadata = {
  title: "情绪黑胶打字机 · Vinyl Typewriter",
  description:
    "在敲字瞬间获得零延迟视听疗愈，将此刻的碎碎念压制成专属黑胶唱片。",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen overflow-hidden antialiased">
        {children}
        <Analytics />
      </body>
    </html>
  );
}
