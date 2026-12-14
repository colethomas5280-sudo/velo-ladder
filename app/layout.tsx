import type { Metadata, Viewport } from "next";
import { Inter, Inter_Tight } from "next/font/google";
import "./globals.css";
import RegisterServiceWorker from "@/components/RegisterServiceWorker";

const display = Inter_Tight({
  variable: "--font-display",
  subsets: ["latin"],
});
const body = Inter({
  variable: "--font-body",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Velo Ladder",
  description: "Weighted-ball velocity tracker for pitching athletes",
  appleWebApp: {
    capable: true,
    title: "Velo Ladder",
    statusBarStyle: "black-translucent",
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f2f0e8" },
    { media: "(prefers-color-scheme: dark)", color: "#0e1117" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      data-theme="light"
      className={`${display.variable} ${body.variable}`}
    >
      <body>
        {children}
        <RegisterServiceWorker />
      </body>
    </html>
  );
}
