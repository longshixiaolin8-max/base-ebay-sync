/** Closed by default: a reference for the words on this page, not something to read each time. */
export function HowItWorksCard() {
  return (
    <details className="card card-pad how-it-works-card">
      <summary>この画面の見かた</summary>
      <div className="how-it-works-legend">
        <ul>
          <li>
            <span className="badge ok">合っています</span>BASE・eBay に出ている数が、このサービスの在庫と合っています。
          </li>
          <li>
            <span className="badge warn">数の食い違い</span>どちらかのサイトに、違う数が出ています。BASE は6時間ごと、eBay は1日1回確かめています。合えば自動で消えます。
          </li>
          <li>
            <span className="badge error">売り越しの疑い</span>在庫がなくなったあとに、もう一方のサイトでも注文が入りました。早めに確かめてください。
          </li>
          <li>
            <span className="badge">取り置き</span>両方のサイトで同時に売れるのを防ぐため、eBay に少なく出している数です。最近売れた商品だけ、自動で決まります。最後の1個は取り置きせず、eBay にも出します。
          </li>
        </ul>
      </div>
    </details>
  );
}
