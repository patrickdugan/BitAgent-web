import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";

const title = "BitAgent — Bitcoin to TradeLayer";
const description =
  "A simulation-first Bitcoin and NEAR Intents onboarding journey for one supported TradeLayer strategy.";

const DEFAULT_ORIGIN = "https://bitagent.openai.site";
const SAFE_HOST = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*|\[[0-9a-fA-F:]+\])(?::\d{1,5})?$/;

function safeMetadataOrigin(rawProto: string | null, rawHost: string | null): string {
  const protoToken = (rawProto ?? "https").split(",")[0]?.trim().toLowerCase() ?? "https";
  const protocol = protoToken === "http" || protoToken === "https" ? protoToken : "https";
  const hostToken = (rawHost ?? "").split(",")[0]?.trim() ?? "";
  if (!hostToken || hostToken.length > 255 || !SAFE_HOST.test(hostToken)) {
    return DEFAULT_ORIGIN;
  }
  const portMatch = hostToken.match(/:(\d{1,5})$/);
  if (portMatch) {
    const port = Number(portMatch[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return DEFAULT_ORIGIN;
  }
  try {
    const parsed = new URL(`${protocol}://${hostToken}`);
    return parsed.origin;
  } catch {
    return DEFAULT_ORIGIN;
  }
}

export async function generateMetadata(): Promise<Metadata> {
  const requestHeaders = await headers();
  const origin = safeMetadataOrigin(
    requestHeaders.get("x-forwarded-proto"),
    requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host"),
  );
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
