import Link from "next/link";
import { EmptyState } from "@/components/Skeleton";
import { Tabs } from "@/components/ui/Tabs";
import { LinkIcon } from "@/components/icons";
import { dutyNotice, isOrderStatusTerminal, ORDER_ACTION_LABEL, ORDER_STATUS_BADGE, ORDER_STATUS_LABEL, orderActionNote, refundedOnEbayNote, shippedOnSiteNote, shortageNotice, orderActions, unknownFeeNote } from "@/lib/order-copy";
import { confirmWithoutCostNote } from "@/lib/cost-missing";
import { OrderCostBox } from "./OrderCostBox";
import { OrderRestockBox } from "./OrderRestockBox";
import { OrderShipTo } from "./OrderShipTo";
import { OrderTimeline } from "./OrderTimeline";
import { EbayTrackingFields, OrderTrackingBox, TrackingHint } from "./OrderTracking";
import { ebayCarrierLabel } from "@ai-ec/core/ebay-tracking";
import { canSendTracking, trackingProblem } from "@/lib/order-tracking";
import { showsRestockBox } from "@/lib/order-restock";
import { asksForRefund, NOTHING_TYPED, type OrderTyped } from "@/lib/order-typed";
import type { OrderRow } from "./types";
import type { OrderStatus } from "@ai-ec/core";

interface OrderDetailPanelProps {
  order: OrderRow;
  usdPerJpy: number | null;
  avgProfitMarginBasisPoints: number | null;
  activeTab: "info" | "customer" | "profit" | "timeline";
  onTabChange: (tab: "info" | "customer" | "profit" | "timeline") => void;
  /** What was typed for this order and is not saved. */
  typed: OrderTyped;
  onTyped: (part: Partial<OrderTyped>) => void;
  onSubmitStatusChange: () => void;
  onFinalizeProfit: () => void;
  onTrackingSent: () => void;
  onCostSaved: () => void;
  /** The stock was put back: a returned order's profit changed with it. */
  onRestocked: () => void;
  busy: boolean;
  /** Absent on a phone, where "back to the list" is above the panel. */
  onClose?: () => void;
}

function jpy(n: number): string {
  return `¥${n.toLocaleString()}`;
}

function pct(bps: number | null): string {
  return bps === null ? "—" : `${(bps / 100).toFixed(1)}%`;
}

export function OrderDetailPanel({
  order,
  usdPerJpy,
  avgProfitMarginBasisPoints,
  activeTab,
  onTabChange,
  typed,
  onTyped,
  onSubmitStatusChange,
  onFinalizeProfit,
  onTrackingSent,
  onCostSaved,
  onRestocked,
  busy,
  onClose,
}: OrderDetailPanelProps) {
  const { nextStatus, extra, ddpConfirmed } = typed;
  const onExtraChange = (next: OrderTyped["extra"]) => onTyped({ extra: next });
  const actions = orderActions(order.status);
  const confirmNote = confirmWithoutCostNote([order]);
  const priceMissing = order.profit.priceMissing === true;
  const feeNote = priceMissing ? null : unknownFeeNote(order);
  const cancelled = order.status === "CANCELLED";
  const actionNote = nextStatus ? orderActionNote(nextStatus, order) : null;
  const actionButton = (s: OrderStatus) => (
    <button key={s} type="button" className={nextStatus === s ? "" : "secondary"} aria-pressed={nextStatus === s} onClick={() => onTyped({ nextStatus: s, ddpConfirmed: false })}>
      {ORDER_ACTION_LABEL[s]}
    </button>
  );
  const revenueJpy = usdPerJpy ? Math.round(order.profit.revenueUsdCents / 100 / usdPerJpy) : null;
  const feesJpy = usdPerJpy ? Math.round(((order.ebayFeeUsdCents ?? 0) + (order.paymentFeeUsdCents ?? 0)) / 100 / usdPerJpy) : null;
  // With no amount entered, a refunded order gave everything back (getLiveOrderProfit).
  const refundedUsdCents = cancelled ? 0 : (order.returnAmountUsdCents ?? (order.status === "REFUNDED" ? order.profit.revenueUsdCents : 0));
  const otherUsdCents = cancelled ? 0 : (order.adSpendUsdCents ?? 0) + (order.fxCostUsdCents ?? 0);
  const netProfitJpy = usdPerJpy ? Math.round(order.profit.netProfitUsdCents / 100 / usdPerJpy) : null;
  const twice = shortageNotice(order);
  const ddpUnconfirmed = dutyNotice(order) === "required";
  const trackingBlocked = nextStatus === "SHIPPED" && order.channel === "ebay" && trackingProblem(extra.trackingNumber, extra.shippingCarrierCode) !== null;
  const ddpUnknown = dutyNotice(order) === "unknown";

  return (
    <div className="card inventory-detail-panel">
      {onClose && (
        <button type="button" className="icon-button inventory-detail-close" onClick={onClose} aria-label="閉じる">
          ✕
        </button>
      )}

      <div className="inventory-detail-header">
        {order.product?.images[0] ? <img src={order.product.images[0]} alt="" className="inventory-detail-thumb" /> : <div className="inventory-detail-thumb inventory-detail-thumb-empty" aria-hidden="true" />}
        <div>
          <div style={{ display: "flex", gap: "0.4rem", alignItems: "center", flexWrap: "wrap" }}>
            <h3>{order.product?.title ?? "(商品が見つかりません)"}</h3>
            <span className={ORDER_STATUS_BADGE[order.status]}>{ORDER_STATUS_LABEL[order.status]}</span>
          </div>
          <div className="inventory-detail-meta">
            {order.channel === "ebay" ? "eBay" : "BASE"}の注文 {order.externalOrderId}
          </div>
        </div>
        <Link href={`/products/detail?id=${order.productId}`} className="icon-button" aria-label="商品のページを開く" title="商品のページを開く">
          <LinkIcon width={16} height={16} />
        </Link>
      </div>

      {twice && (
        <div className="order-margin-alert">
          在庫が足りないかもしれません
          <p>
            {twice} <Link href="/sync-errors/">くわしく見る</Link>
          </p>
        </div>
      )}

      {ddpUnconfirmed && (
        <div className="order-margin-alert">
          関税の前払い(DDP)で送る必要がありそうです
          <p>{order.ddp.reasonJa}</p>
        </div>
      )}

      {ddpUnknown && (
        <div className="order-margin-alert">
          関税の前払い(DDP)が必要か、判定できません
          <p>{order.ddp.reasonJa}</p>
        </div>
      )}

      {order.belowAverageMargin && (
        <div className="order-margin-alert">
          利益率が低めです
          <p>
            この注文は{pct(order.profit.profitMarginBasisPoints)}、最近の注文の平均は{pct(avgProfitMarginBasisPoints)}です。
          </p>
        </div>
      )}

      <Tabs
        tabs={[
          { id: "info", label: "発送・状態" },
          { id: "customer", label: "購入者" },
          { id: "profit", label: "利益" },
          { id: "timeline", label: "これまでの動き" },
        ]}
        active={activeTab}
        onChange={(id) => onTabChange(id as typeof activeTab)}
      />

      {activeTab === "info" && (
        <div className="inventory-detail-overview">
          <dl className="inventory-detail-rows">
            <div>
              <dt>注文番号</dt>
              <dd>{order.externalOrderId}</dd>
            </div>
            {order.product && (
              <div>
                <dt>商品コード</dt>
                <dd>{order.product.sku}</dd>
              </div>
            )}
            <div>
              <dt>注文日時</dt>
              <dd>{new Date(order.placedAt).toLocaleString("ja-JP")}</dd>
            </div>
            <div>
              <dt>数量</dt>
              <dd>{order.quantity}</dd>
            </div>
            {order.trackingNumber && (
              <div>
                <dt>追跡番号</dt>
                <dd>
                  {order.trackingNumber}({ebayCarrierLabel(order.shippingCarrierCode)})
                  {order.channel === "ebay" &&
                    (order.ebayTrackingSyncedAt ? (
                      <span className="badge ok" style={{ marginLeft: "0.4rem" }}>
                        eBay に送信済み
                      </span>
                    ) : (
                      <span className="badge warn" style={{ marginLeft: "0.4rem" }}>
                        eBay にまだ送っていません
                      </span>
                    ))}
                </dd>
              </div>
            )}
          </dl>
          <OrderShipTo key={order.id} orderId={order.id} channel={order.channel} />

          {canSendTracking(order) && (
            <OrderTrackingBox
              key={`tracking-${order.id}`}
              orderId={order.id}
              current={{ trackingNumber: order.trackingNumber, carrier: order.shippingCarrierCode }}
              typed={typed.resend}
              onTyped={(resend) => onTyped({ resend })}
              onSent={onTrackingSent}
            />
          )}

          {showsRestockBox(order.status) && <OrderRestockBox orderId={order.id} status={order.status} onRestocked={onRestocked} />}

          <div className="section-eyebrow" style={{ marginTop: "1rem" }}>
            この注文はどうなりましたか
          </div>
          {isOrderStatusTerminal(order.status) ? (
            <p className="inventory-detail-hint">この注文は終わっています。</p>
          ) : (
            <>
              {refundedOnEbayNote(order) && <p className="inventory-detail-hint">{refundedOnEbayNote(order)}</p>}
              {actions.main.includes("SHIPPED") && <p className="inventory-detail-hint">{shippedOnSiteNote(order)}</p>}
              <div className="inventory-detail-actions">
                {actions.main.map(actionButton)}
              </div>
              {actions.optional.length > 0 && (
                <details className="order-costs">
                  <summary>発送の前の記録を残す(しなくてもかまいません)</summary>
                  <div className="inventory-detail-actions">{actions.optional.map(actionButton)}</div>
                </details>
              )}
              {order.profitFinalizedAt && <p className="inventory-detail-hint">利益は確定済みです。費用や返金を入れると、確定は取り消され、計算し直します。</p>}

              {nextStatus && (
                <div style={{ marginTop: "0.75rem" }}>
                  <div className="specifics-grid">
                    {nextStatus === "SHIPPED" && order.channel === "ebay" && (
                      <EbayTrackingFields
                        trackingNumber={extra.trackingNumber}
                        carrier={extra.shippingCarrierCode}
                        onChange={(next) => onExtraChange({ ...extra, trackingNumber: next.trackingNumber, shippingCarrierCode: next.carrier })}
                      />
                    )}
                    {nextStatus === "SHIPPED" && order.channel !== "ebay" && (
                      <>
                        <label className="specifics-field">
                          <span>追跡番号</span>
                          <input type="text" value={extra.trackingNumber} onChange={(e) => onExtraChange({ ...extra, trackingNumber: e.target.value })} />
                        </label>
                        <label className="specifics-field">
                          <span>運送会社</span>
                          <input type="text" placeholder="例: ヤマト運輸" value={extra.shippingCarrierCode} onChange={(e) => onExtraChange({ ...extra, shippingCarrierCode: e.target.value })} />
                        </label>
                      </>
                    )}
                    {asksForRefund(nextStatus) && (
                      <label className="specifics-field">
                        <span>返金額(USD){nextStatus === "REFUNDED" ? "・空欄なら前に入れた額か全額" : ""}</span>
                        <input type="text" inputMode="decimal" value={extra.returnAmountUsdCents} onChange={(e) => onExtraChange({ ...extra, returnAmountUsdCents: e.target.value })} />
                      </label>
                    )}
                    <label className="specifics-field">
                      <span>かかった送料(円・任意)</span>
                      <input type="text" inputMode="numeric" value={extra.shippingCostJpy} onChange={(e) => onExtraChange({ ...extra, shippingCostJpy: e.target.value })} />
                    </label>
                  </div>
                  {nextStatus === "SHIPPED" && order.channel === "ebay" && (
                    <>
                      <TrackingHint trackingNumber={extra.trackingNumber} carrier={extra.shippingCarrierCode} />
                      <p className="inventory-detail-hint">追跡番号は eBay にも自動で送ります。まだ無いときは空欄のまま進めて、あとからこの画面で送れます。</p>
                    </>
                  )}
                  <details className="order-costs">
                    <summary>ほかの費用も入れる(任意・利益の計算に使います)</summary>
                    <div className="specifics-grid">
                      <label className="specifics-field">
                        <span>eBay手数料(USD)</span>
                        <input type="text" inputMode="decimal" value={extra.ebayFeeUsdCents} onChange={(e) => onExtraChange({ ...extra, ebayFeeUsdCents: e.target.value })} />
                      </label>
                      <label className="specifics-field">
                        <span>決済手数料(USD)</span>
                        <input type="text" inputMode="decimal" value={extra.paymentFeeUsdCents} onChange={(e) => onExtraChange({ ...extra, paymentFeeUsdCents: e.target.value })} />
                      </label>
                      <label className="specifics-field">
                        <span>広告費(USD)</span>
                        <input type="text" inputMode="decimal" value={extra.adSpendUsdCents} onChange={(e) => onExtraChange({ ...extra, adSpendUsdCents: e.target.value })} />
                      </label>
                      <label className="specifics-field">
                        <span>為替コスト(USD)</span>
                        <input type="text" inputMode="decimal" value={extra.fxCostUsdCents} onChange={(e) => onExtraChange({ ...extra, fxCostUsdCents: e.target.value })} />
                      </label>
                    </div>
                  </details>
                  {actionNote && <p className="inventory-detail-hint">{actionNote}</p>}
                  {nextStatus === "SHIPPED" && ddpUnconfirmed && (
                    <label className="specifics-field" style={{ marginTop: "0.75rem", flexDirection: "row", alignItems: "center", gap: "0.5rem" }}>
                      <input type="checkbox" checked={ddpConfirmed} onChange={(e) => onTyped({ ddpConfirmed: e.target.checked })} />
                      <span>関税の前払い(DDP)ができる送り方で発送しました</span>
                    </label>
                  )}
                  <div className="parcel-buttons" style={{ marginTop: "0.75rem" }}>
                    <button type="button" className="secondary" onClick={() => onTyped({ nextStatus: null, extra: NOTHING_TYPED.extra, ddpConfirmed: false })} disabled={busy}>
                      やめる
                    </button>
                    <button
                      type="button"
                      onClick={onSubmitStatusChange}
                      disabled={busy || trackingBlocked || (nextStatus === "SHIPPED" && ddpUnconfirmed && !ddpConfirmed)}
                    >
                      {busy ? "更新中..." : `「${ORDER_STATUS_LABEL[nextStatus]}」にする`}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {activeTab === "customer" && (
        <div className="inventory-detail-overview">
          {order.channel === "base" && order.buyerEmail ? (
            <dl className="inventory-detail-rows">
              <div>
                <dt>購入者名</dt>
                <dd>{order.buyerName ?? "—"}</dd>
              </div>
              <div>
                <dt>メールアドレス</dt>
                <dd>{order.buyerEmail}</dd>
              </div>
            </dl>
          ) : order.channel === "ebay" ? (
            <EmptyState>eBay の購入者の情報は、このサービスに保存していません。発送先は「発送・状態」の「発送先を見る」で確認できます。</EmptyState>
          ) : (
            <EmptyState>購入者情報がまだ記録されていません(この注文がこの機能の追加前に同期された可能性があります)。</EmptyState>
          )}
          {order.channel === "base" && <p className="inventory-detail-hint">発送先は「発送・状態」の「発送先を見る」で確認できます。</p>}
        </div>
      )}

      {activeTab === "profit" && (
        <div className="inventory-detail-overview">
          <div className="section-eyebrow">利益の内わけ</div>
          <dl className="inventory-detail-rows order-profit-summary">
            <div>
              <dt>売れた金額{order.quantity > 1 ? `(${order.quantity}点)` : ""}</dt>
              <dd>{priceMissing ? "不明" : revenueJpy !== null ? jpy(revenueJpy) : "—"}</dd>
            </div>
            <div>
              <dt>仕入れ値</dt>
              <dd>{order.costJpy != null ? jpy(order.costJpy * order.quantity) : order.profit.costMissing ? "未入力" : "—"}</dd>
            </div>
            <div>
              <dt>手数料</dt>
              <dd>{feeNote || (priceMissing && order.ebayFeeUsdCents === null && order.paymentFeeUsdCents === null) ? "未入力" : feesJpy !== null ? jpy(feesJpy) : "—"}</dd>
            </div>
            <div>
              <dt>送料</dt>
              <dd>{order.shippingCostJpy != null ? jpy(order.shippingCostJpy) : "—"}</dd>
            </div>
            {refundedUsdCents > 0 && (
              <div>
                <dt>返金</dt>
                <dd>{usdPerJpy ? jpy(Math.round(refundedUsdCents / 100 / usdPerJpy)) : "—"}</dd>
              </div>
            )}
            {otherUsdCents > 0 && (
              <div>
                <dt>広告費・為替の費用</dt>
                <dd>{usdPerJpy ? jpy(Math.round(otherUsdCents / 100 / usdPerJpy)) : "—"}</dd>
              </div>
            )}
            <div className="order-profit-highlight">
              <dt>{order.profit.finalized ? "確定利益" : "利益(見込み)"}{order.profit.costMissing && "・仕入れを引く前"}</dt>
              <dd>{netProfitJpy !== null && !cancelled && !priceMissing ? jpy(netProfitJpy) : "—"}</dd>
            </div>
            <div className="order-profit-highlight">
              <dt>利益率</dt>
              <dd>{pct(order.profit.profitMarginBasisPoints)}</dd>
            </div>
          </dl>

          {priceMissing && (
            <p className="inventory-detail-hint">
              売れた金額が分からない注文です(ドル以外で売れたときなど)。売上と利益の合計には入れていません。金額は、{order.channel === "ebay" ? "eBay" : "BASE"} の管理画面で確かめてください。
            </p>
          )}
          {feeNote && <p className="inventory-detail-hint">{feeNote}</p>}
          {cancelled && <p className="inventory-detail-hint">キャンセルされた注文なので、売上と利益には入れていません。</p>}
          {order.status === "REFUNDED" && order.returnAmountUsdCents === null && (
            <p className="inventory-detail-hint">返金額が入っていないため、全額を返したものとして計算しています。</p>
          )}
          {order.channel === "ebay" && (order.returnAmountUsdCents ?? 0) > 0 && !cancelled && (
            <p className="inventory-detail-hint">eBay で返金した額は、自動でここに入ります。返金で eBay の手数料が戻っていても、その分はまだ入っていません。</p>
          )}
          {!cancelled && (
            <OrderCostBox
              key={`cost-${order.id}-${order.costJpy}`}
              orderId={order.id}
              quantity={order.quantity}
              costJpy={order.costJpy}
              productCostJpy={order.product?.costJpy ?? null}
              typed={typed.cost}
              onTyped={(cost) => onTyped({ cost })}
              onSaved={onCostSaved}
            />
          )}
          {!order.profitFinalizedAt && !cancelled && !priceMissing && (
            <>
              <button type="button" className="secondary" style={{ marginTop: "0.9rem" }} onClick={onFinalizeProfit} disabled={busy}>
                {busy ? "処理中..." : "利益を確定する"}
              </button>
              {confirmNote && <p className="inventory-detail-hint">{confirmNote}</p>}
            </>
          )}
        </div>
      )}

      {activeTab === "timeline" && (
        <div className="inventory-detail-overview">
          <OrderTimeline order={order} />
        </div>
      )}
    </div>
  );
}
