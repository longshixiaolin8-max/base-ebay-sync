import Link from "next/link";
import type { ReactNode } from "react";
import { BrandMark } from "@/components/BrandMark";
import { PublicDocumentBack, PublicDocumentLinks } from "@/components/PublicDocumentLinks";

export function PublicDocument({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="landing" style={{ minHeight: "100dvh" }}>
      <header className="landing-topbar">
        <Link href="/" className="app-brand landing-brand">
          <BrandMark />
          BASE <span className="app-brand-ebay">eBay</span> Sync
        </Link>
        <div className="landing-topbar-actions">
          <PublicDocumentLinks />
        </div>
      </header>
      <article className="landing-section" style={{ maxWidth: 860, lineHeight: 1.85 }}>
        <h1 className="landing-section-title" style={{ textAlign: "left" }}>{title}</h1>
        {children}
        <p style={{ marginTop: "2rem" }}><PublicDocumentBack /></p>
      </article>
    </main>
  );
}
