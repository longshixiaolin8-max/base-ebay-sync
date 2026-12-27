/**
 * Every photo the buyer will see; a tap opens the full size. Side by side to swipe on a phone;
 * `wrap` (a mouse cannot swipe) puts them in rows, all in sight.
 */
export function PhotoStrip({ images, title, wrap = false }: { images: string[]; title: string; wrap?: boolean }) {
  if (images.length === 0) return <p className="auth-error">写真がありません。</p>;
  return (
    <div>
      <div className={wrap ? "photo-strip photo-strip-wrap" : "photo-strip"} role="list" aria-label="商品の写真">
        {images.map((src, i) => (
          <a key={`${i}-${src}`} role="listitem" href={src} target="_blank" rel="noopener noreferrer">
            <img src={src} alt={`${title}（${i + 1}/${images.length}）`} loading={i < 2 ? "eager" : "lazy"} decoding="async" />
          </a>
        ))}
      </div>
      {images.length > 1 && <p className="draft-editor-readonly-note">写真 {images.length}枚{wrap ? "（押すと大きく見られます）" : "（横に動かすと全部見られます）"}</p>}
    </div>
  );
}
