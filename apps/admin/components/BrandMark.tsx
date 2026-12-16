/**
 * Brand mark: a quiet globe-and-arrow glyph ("your shop, overseas"). Replaces the old
 * "AI" badge, which made the product read as an AI gadget rather than a store tool.
 */
export function BrandMark() {
  return (
    <span className="app-brand-mark" aria-hidden>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18" />
        <path d="M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" />
      </svg>
    </span>
  );
}
