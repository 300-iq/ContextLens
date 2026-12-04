import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ContextLens · Local context workbench",
  description: "See and select the context behind an answer. A local ContextLens prototype powered by Ollama.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
