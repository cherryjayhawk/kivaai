import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { GooeyToaster } from "@/components/ui/goey-toaster";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Kiva Dashboard",
  description: "Dashboard CRM dan agen penjualan AI",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="id" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col font-sans">
        {children}
        <GooeyToaster />
      </body>
    </html>
  );
}

