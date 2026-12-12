import { DM_Sans } from "next/font/google";
import localFont from "next/font/local";

// The landing page's and the sign-in page's type.
const sans = DM_Sans({ subsets: ["latin"], weight: "variable", axes: ["opsz"], variable: "--dm" });
const mono = localFont({ src: "./PaperMono-Variable.woff2", weight: "100 800", variable: "--pm" });
export const fonts = `${sans.variable} ${mono.variable}`;
