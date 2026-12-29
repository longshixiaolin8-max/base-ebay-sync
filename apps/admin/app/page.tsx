"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BoxIcon, CoinIcon, MenuIcon, SyncIcon, TrendUpIcon } from "@/components/icons";
import { publicApiGet } from "@/lib/api-client";
import { formatStripeAmount } from "@/lib/format";
import { BrandMark } from "@/components/BrandMark";
import { PLAN_CATALOG } from "@ai-ec/core/pricing";

interface PublicPricing {
  unitAmount: number;
  currency: string;
  interval: string;
  trialDays: number;
  live: boolean;
}

const EXAMPLE_LISTING = {
  titleJa: "ヴィンテージ リング ガーネット 9号",
  status: "承認待ち",
  ebayPriceUsd: 79.0,
  estimatedProfitJpy: 6200,
};

const PAIN_POINTS = [
  "英語での商品説明・出品作業に時間と語学力が必要",
  "BASEとeBay、在庫を手作業で二重管理すると売り違いのリスクがある",
  "為替・送料・利益率を考えた価格設定が面倒",
  "出品作業に割ける時間がなく、海外販売に踏み出せない",
];

const FEATURES = [
  {
    icon: BoxIcon,
    title: "英語の出品文を自動で作成",
    body: "BASEの商品情報から、英語のタイトル・説明文・eBayのカテゴリと必須項目を作ります。辞書と決まったルールで作り、足りないときだけAIを使います。自動出品をオンにするまでは、承認したものだけをeBayに公開します。",
  },
  {
    icon: SyncIcon,
    title: "BASE / eBay 在庫自動同期",
    body: "片方で売れたら、もう片方の在庫も自動で減らします。同じ商品が両方で売れてしまう心配を小さくします。",
  },
  {
    icon: CoinIcon,
    title: "価格・利益管理",
    body: "手数料・送料・為替を入れて、BASEで売ったときと同じ利益が残るeBayの価格を計算します。売上と利益も同じ画面で見られます。",
  },
  {
    icon: TrendUpIcon,
    title: "注文と発送をまとめて",
    body: "BASEとeBayの注文を1つの画面に並べ、期限の近い順に発送できます。うまくいかなかったことは、理由と直し方を日本語でお知らせします。",
  },
];

const STEPS = [
  "無料アカウントを作成し、メールアドレスを確認",
  "お支払い方法を登録し（カード番号はStripeが扱います）、BASEとeBayにログインしてつなぐ",
  "出品内容を確認してeBayへ出品（慣れたら自動出品も可能）。在庫・注文は自動で同期",
];

/** What the advertised plan really allows: the same numbers the server stops at. */
const STANDARD = PLAN_CATALOG.standard;

function priceLabel(pricing: PublicPricing | null): string {
  if (!pricing) return "料金を取得中";
  const value = formatStripeAmount(pricing.unitAmount, pricing.currency);
  return `${value} / ${pricing.interval === "month" ? "月" : pricing.interval}`;
}

export default function LandingPage() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [pricing, setPricing] = useState<PublicPricing | null>(null);
  const [signupReady, setSignupReady] = useState(true);

  useEffect(() => {
    publicApiGet<PublicPricing>("/public/pricing")
      .then((res) => {
        setPricing(res);
        setSignupReady(true);
      })
      .catch(() => setSignupReady(false));
  }, []);

  return (
    <div className="landing">
      <header className="landing-topbar">
        <Link href="/" className="app-brand landing-brand">
          <BrandMark />
          BASE <span className="app-brand-ebay">eBay</span> Sync
        </Link>
        <div className="landing-topbar-actions">
          <Link href="/login" className="landing-login-link">ログイン</Link>
          <button
            type="button"
            className="landing-menu-button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="メニュー"
            aria-expanded={menuOpen}
          >
            <MenuIcon />
          </button>
        </div>
      </header>

      {menuOpen && (
        <nav className="landing-mobile-menu">
          <a href="#features" onClick={() => setMenuOpen(false)}>できること</a>
          <a href="#how-it-works" onClick={() => setMenuOpen(false)}>使い方</a>
          <a href="#plan" onClick={() => setMenuOpen(false)}>料金</a>
          <Link href="/signup" onClick={() => setMenuOpen(false)}>新規登録</Link>
          <Link href="/login" onClick={() => setMenuOpen(false)}>ログイン</Link>
        </nav>
      )}

      <section className="landing-hero">
        <h1>BASEの商品を、eBayへ。在庫と利益も、ひとつに。</h1>
        <p className="landing-hero-lead">
          BASEの商品から英語の出品文を作り、eBayに出品。BASEとeBayの在庫・注文・利益を、ひとつの画面で管理できます。
        </p>
        <div className="landing-hero-cta">
          <Link href="/signup" className="landing-cta-primary" aria-disabled={!signupReady}>
            {signupReady ? "無料で始める" : "新規受付状況を確認中"}
          </Link>
          <a href="#how-it-works" className="landing-cta-secondary">使い方を見る</a>
        </div>
        <p className="landing-hero-note">
          メール確認・2段階認証に対応。{pricing ? `${pricing.trialDays}日間無料 / いつでも解約可能` : "料金は登録前に確認できます"}
        </p>

        <div className="card landing-example-card">
          <span className="landing-example-tag">画面イメージ(サンプル)</span>
          <div className="match-card" style={{ marginTop: "0.6rem" }}>
            <div className="match-card-thumb" />
            <div style={{ flex: 1 }}>
              <div className="match-card-title">{EXAMPLE_LISTING.titleJa}</div>
              <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginTop: "0.3rem" }}>
                <span className="badge">BASE</span>
                <span aria-hidden="true">→</span>
                <span className="badge">eBay</span>
                <span className="badge warn">{EXAMPLE_LISTING.status}</span>
              </div>
            </div>
          </div>
          <dl className="landing-example-figures">
            <div>
              <dt>想定価格(eBay)</dt>
              <dd>US ${EXAMPLE_LISTING.ebayPriceUsd.toFixed(2)}</dd>
            </div>
            <div>
              <dt>見込み利益</dt>
              <dd>約¥{EXAMPLE_LISTING.estimatedProfitJpy.toLocaleString()}</dd>
            </div>
          </dl>
          <p className="landing-example-disclaimer">※実際の利用者データではなく、画面説明用のサンプルです。</p>
        </div>
      </section>

      <section className="landing-section">
        <h2 className="landing-section-title">こんな悩みをまとめて解決</h2>
        <ul className="landing-pain-list">
          {PAIN_POINTS.map((point) => <li key={point}>{point}</li>)}
        </ul>
      </section>

      <section id="features" className="landing-section">
        <h2 className="landing-section-title">できること</h2>
        <div className="landing-feature-grid">
          {FEATURES.map((feature) => {
            const Icon = feature.icon;
            return (
              <div key={feature.title} className="card card-pad landing-feature-card">
                <span className="landing-feature-icon"><Icon /></span>
                <h3>{feature.title}</h3>
                <p>{feature.body}</p>
              </div>
            );
          })}
        </div>
      </section>

      <section id="how-it-works" className="landing-section">
        <h2 className="landing-section-title">今日から使い始めるまで</h2>
        <ol className="landing-steps">
          {STEPS.map((step, i) => (
            <li key={step}>
              <span className="landing-step-number">{i + 1}</span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
      </section>

      <section id="plan" className="landing-section">
        <h2 className="landing-section-title">料金</h2>
        <div className="card card-pad landing-plan-card">
          <div className="landing-plan-header">
            <strong>スタンダード</strong>
            {pricing && <span className="badge ok">{pricing.trialDays}日間無料</span>}
          </div>
          <div className="landing-plan-price">
            <span className="landing-plan-price-amount">{signupReady ? priceLabel(pricing) : "新規受付準備中"}</span>
          </div>
          <ul className="landing-plan-limits">
            <li>商品登録数 {STANDARD.maxManagedProducts.toLocaleString()}点まで</li>
            <li>AI出品ドラフト生成 月{STANDARD.maxAiGenerationsPerMonth.toLocaleString()}回(1日{STANDARD.maxAiGenerationsPerDay}回)まで(写真からの下書きなど AI を多く使う月は、これより少ない回数で上限になることがあります)</li>
            <li>このサービスから送る写真 月{STANDARD.maxPhotoUploadsPerMonth.toLocaleString()}枚まで(BASE に載せてある写真は数えません)</li>
            <li>BASE / eBay連携、在庫・注文同期、分析、監査ログ、同期エラー管理</li>
          </ul>
          <p className="landing-plan-note">
            実際の請求額・通貨・請求周期はStripe Checkoutに表示される内容が最終確認画面です。
            無料期間終了前に解約した場合、その後の継続課金は行われません。
          </p>
          <Link href="/signup" className="landing-cta-primary">アカウントを作成する</Link>
        </div>
      </section>

      <section className="landing-section landing-footer-cta">
        <h2 className="landing-section-title">BASEから海外販売を始める</h2>
        <p className="landing-hero-lead">登録からメール確認、決済設定、BASE/eBay接続までオンラインで完結します。</p>
        <Link href="/signup" className="landing-cta-primary">無料で始める</Link>
      </section>

      <footer className="landing-footer" style={{ flexWrap: "wrap" }}>
        <span>© BASE eBay Sync</span>
        <Link href="/terms">利用規約</Link>
        <Link href="/privacy">プライバシー</Link>
        <Link href="/legal">特商法表記</Link>
        <Link href="/support">サポート</Link>
        <Link href="/login">ログイン</Link>
      </footer>
    </div>
  );
}
