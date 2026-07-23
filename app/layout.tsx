import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";

const title = "BitAgent — Bitcoin to TradeLayer";
const description =
  "A simulation-first Bitcoin and NEAR Intents onboarding journey for one supported TradeLayer strategy.";

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const protocol = requestHeaders.get("x-forwarded-proto") ?? "https";
  const host =
    requestHeaders.get("x-forwarded-host") ??
    requestHeaders.get("host") ??
    "bitagent.openai.site";
  const origin = `${protocol}://${host}`;
  const preview = new URL("/og-near.png", origin).toString();

  return {
    metadataBase: new URL(origin),
    title,
    description,
    icons: { icon: "/favicon.svg" },
    openGraph: {
      title,
      description,
      type: "website",
      images: [{ url: preview, width: 1731, height: 909, alt: title }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [preview],
    },
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
