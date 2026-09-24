import type { Metadata } from "next";
import {
  IBM_Plex_Mono,
  Inter,
  JetBrains_Mono,
  Source_Serif_4,
} from "next/font/google";
import { Providers } from "./providers";
import { SITE_DESCRIPTION, SITE_NAME, SITE_URL } from "@/lib/site-config";
import "./globals.css";

export const dynamic = "force-dynamic";

// "vietnamese" subset added alongside "latin" — the product ships a vi.json
// locale end-to-end (interview UI, question bank, candidate invite pages),
// so Inter needs Vietnamese diacritic coverage, not just Latin glyphs.
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin", "vietnamese"],
});

const jetbrainsMono = JetBrains_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Report-only faces. The candidate report is a document artefact that is also
// printed to PDF, so it gets a serif heading voice and a tabular mono for
// figures. Product chrome stays on Inter / JetBrains Mono.
const reportSerif = Source_Serif_4({
  variable: "--font-source-serif",
  subsets: ["latin", "vietnamese"],
  display: "swap",
});

const reportMono = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  weight: ["400", "500"],
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: `${SITE_NAME}: AI Interview and CV Screening Platform`,
    template: `%s | ${SITE_NAME}`,
  },
  description: SITE_DESCRIPTION,
  openGraph: {
    siteName: SITE_NAME,
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const publicApiUrl = process.env.API_PUBLIC_URL || process.env.NEXT_PUBLIC_API_URL || "";

  return (
    <html
      lang="en"
      className={`${inter.variable} ${jetbrainsMono.variable} ${reportSerif.variable} ${reportMono.variable} h-full antialiased`}
    >
      <head>
        {publicApiUrl && (
          <script
            dangerouslySetInnerHTML={{
              __html: `window.__PUBLIC_API_URL__ = ${JSON.stringify(publicApiUrl)};`,
            }}
          />
        )}
      </head>
      <body className="h-full overflow-hidden font-sans">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-md focus:bg-accent focus:px-3 focus:py-1.5 focus:text-sm focus:text-white"
        >
          Skip to main content
        </a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
