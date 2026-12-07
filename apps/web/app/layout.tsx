import "./globals.css";
import type { ReactNode } from "react";

export const metadata = { title: "relay", description: "Snapshots of what you're building, on a shared canvas." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The canvas page's inline script sets data-theme here before React starts (so the
    // theme never flashes); expected, so React shouldn't report it as a mismatch.
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap" />
      </head>
      <body>{children}</body>
    </html>
  );
}
