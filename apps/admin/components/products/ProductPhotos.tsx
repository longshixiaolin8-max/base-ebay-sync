"use client";

import { useState } from "react";

/** Every BASE photo, not just the first: one large view plus a strip to switch between them. */
export function ProductPhotos({ images, title }: { images: string[]; title: string }) {
  const [selected, setSelected] = useState(0);
  if (images.length === 0) return <div className="product-photos-empty">写真がありません</div>;
  const current = images[Math.min(selected, images.length - 1)]!;
  return (
    <div className="product-photos">
      <a href={current} target="_blank" rel="noopener noreferrer" className="product-photos-main" title="元の大きさで開く">
        <img src={current} alt={`${title}（${selected + 1}/${images.length}）`} decoding="async" fetchPriority="high" />
      </a>
      <div className="product-photos-meta">
        写真 {images.length}枚{images.length > 1 && `（${selected + 1}枚目を表示中）`}
      </div>
      {images.length > 1 && (
        <div className="product-photos-strip" role="list">
          {images.map((src, i) => (
            <button
              key={`${i}-${src}`}
              type="button"
              role="listitem"
              className={i === selected ? "product-photos-thumb selected" : "product-photos-thumb"}
              onClick={() => setSelected(i)}
              aria-label={`${i + 1}枚目を表示`}
              aria-pressed={i === selected}
            >
              <img src={src} alt="" loading="lazy" decoding="async" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
