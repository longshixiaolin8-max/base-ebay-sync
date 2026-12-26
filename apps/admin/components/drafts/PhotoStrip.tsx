/** Every photo the buyer will see, side by side to swipe; a tap opens the full size. */
export function PhotoStrip({ images, title }: { images: string[]; title: string }) {
  if (images.length === 0) return <p className="auth-error">写真がありません。</p>;
  return (
    <div>
      <div className="photo-strip" role="list" aria-label="商品の写真">
        {images.map((src, i) => (
          <a key={`${i}-${src}`} role="listitem" href={src} target="_blank" rel="noopener noreferrer">
            <img src={src} alt={`${title}（${i + 1}/${images.length}）`} loading={i < 2 ? "eager" : "lazy"} decoding="async" />
          </a>
        ))}
      </div>
      {images.length > 1 && <p className="draft-editor-readonly-note">写真 {images.length}枚（横に動かすと全部見られます）</p>}
    </div>
  );
}
