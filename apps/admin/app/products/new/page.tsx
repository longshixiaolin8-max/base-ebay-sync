"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { type ChosenPhoto, photosHeldBack, sendPhotos } from "@/lib/photo-send";
import { againCanHelp, autosaveFailure, autosaveText, type Autosave } from "@/lib/autosave";
import { apiErrorText, apiGet, apiPost } from "@/lib/api-client";
import { isConnectionLost } from "@/lib/return-to";
import { useRequireAuth } from "@/lib/use-require-auth";
import { LoadFailed, SkeletonRows } from "@/components/Skeleton";
import { Topbar } from "@/components/Topbar";
import { PageHeader } from "@/components/ui/PageHeader";
import { CameraIcon } from "@/components/icons";
import { PhotoDraftPanel, type PendingAnswers } from "@/components/products/PhotoDraftPanel";
import { EbayQuestions } from "@/components/products/EbayQuestions";
import {
  answersHeldText,
  CONDITIONS,
  defaultTarget,
  type EbayReadiness,
  fillEmptyFromDraft,
  type ListingProblem,
  type ListingTarget,
  type ListingTemplate,
  MAX_PHOTOS,
  missingChannels,
  partialLines,
  photoDraftCacheKey,
  type NewListing,
  problemsText,
  type PublishResult,
  publishProgressText,
  TARGETS,
  type UploadSlot,
} from "@/lib/new-listing";
import { typedYen } from "@/lib/order-extra";

/**
 * V2 直接出品: photos → a few facts → listed on BASE (and drafted for eBay). One screen, built
 * for a phone: the camera opens from the first button, photos shrink and upload while the
 * seller types, and everything is saved as it goes, so a closed tab carries on where it was.
 * Nothing is guessed for the seller: what the photos cannot tell (condition, price) is asked.
 */

interface Photo {
  key: string;
  /** In the storage, once it is through. */
  path: string | null;
  preview: string | null;
  state: "uploading" | "ready" | "failed" | "unreadable";
}

interface Fields {
  target: ListingTarget;
  titleJa: string;
  descriptionJa: string;
  conditionKey: string | null;
  price: string;
  stock: string;
  cost: string;
  useTemplate: boolean;
}

const EMPTY_FIELDS: Fields = { target: "both", titleJa: "", descriptionJa: "", conditionKey: null, price: "", stock: "1", cost: "", useTemplate: true };

function fieldsOf(l: NewListing): Fields {
  return {
    target: l.target,
    titleJa: l.titleJa,
    descriptionJa: l.descriptionJa,
    conditionKey: l.conditionKey,
    price: l.priceJpy === null ? "" : String(l.priceJpy),
    stock: String(l.stock),
    cost: l.costJpy === null ? "" : String(l.costJpy),
    useTemplate: l.useTemplate,
  };
}

/** A whole number as typed on a phone ("３，５００円"); NaN for anything else ("1,5" is not 15). */
function toInt(text: string): number | null {
  const n = typedYen(text);
  return n === "invalid" ? NaN : n;
}

function patchOf(f: Fields, photos: Photo[]) {
  return {
    target: f.target,
    titleJa: f.titleJa,
    descriptionJa: f.descriptionJa,
    conditionKey: f.conditionKey,
    priceJpy: toInt(f.price),
    stock: toInt(f.stock) ?? 1,
    costJpy: toInt(f.cost),
    photos: photos.filter((p) => p.state === "ready" && p.path).map((p) => p.path!),
    useTemplate: f.useTemplate,
  };
}

function NewListingPage() {
  const { ready } = useRequireAuth();
  const router = useRouter();
  const params = useSearchParams();
  const idParam = params.get("id");

  const [listing, setListing] = useState<NewListing | null>(null);
  const [unfinished, setUnfinished] = useState<NewListing[] | null>(null);
  const [fields, setFields] = useState<Fields>(EMPTY_FIELDS);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [problems, setProblems] = useState<ListingProblem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** The draft named in the address could not be read: its form is not shown empty, or typing in it would start another draft. */
  const [openFailed, setOpenFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [publishing, setPublishing] = useState(false);
  const [progress, setProgress] = useState<PublishResult | null>(null);
  const [done, setDone] = useState<Extract<PublishResult, { status: "published" }> | null>(null);
  /** What eBay still needs (出品時点で eBay に必要な情報); null until checked after a change. */
  const [ebayReady, setEbayReady] = useState<EbayReadiness | null>(null);
  const [checkingEbay, setCheckingEbay] = useState(false);
  /** The shop's BASE template (専用テンプレート); undefined while it is being read. */
  const [baseTemplate, setBaseTemplate] = useState<ListingTemplate | null | undefined>(undefined);
  /** The shop's 書き方 (layout), when it has one: the description can be tidied into it. */
  const [hasLayout, setHasLayout] = useState(false);
  const [tidying, setTidying] = useState(false);
  const [tidyNote, setTidyNote] = useState<string | null>(null);
  const [beforeTidy, setBeforeTidy] = useState<string | null>(null);
  /** Connected sales channels; null while unknown (nothing is hidden then). */
  const [connected, setConnected] = useState<{ base: boolean; ebay: boolean } | null>(null);
  const connectedRef = useRef<{ base: boolean; ebay: boolean } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const dirty = useRef(false);
  /** Where the automatic save stands, said under the button; null while nothing was entered. */
  const [autosave, setAutosave] = useState<Autosave | null>(null);
  const [retry, setRetry] = useState(0);
  /** The photos chosen here that are not through yet. */
  const chosenPhotos = useRef(new Map<string, ChosenPhoto>());
  const chosenCount = useRef(0);
  // A photo still on its way, or not through, is lost with the page.
  useUnsavedGuard((autosave !== null && autosave.state !== "saved") || photos.some((p) => p.state !== "ready"));
  /** The listing already on screen: the id in the address changing to it reloads nothing. */
  const shownId = useRef<string | null>(null);
  /** The draft being made (or made) for this form: typing and choosing photos at once make only one. */
  const creating = useRef<Promise<NewListing> | null>(null);
  /** Answers to the photo questions that are not in the description yet. */
  const pendingAnswers: PendingAnswers = useRef(null);
  /** What is on screen now: a save that was under way meanwhile did not cover it. */
  const onScreen = useRef({ fields, photos });
  onScreen.current = { fields, photos };
  const listingId = listing?.id ?? null;

  // Load the listing being worked on, or the unfinished ones to carry on with.
  useEffect(() => {
    if (!ready) return;
    if (idParam && idParam === shownId.current) return;
    shownId.current = idParam;
    let cancelled = false;
    creating.current = null;
    setAutosave(null);
    setLoading(true);
    setError(null);
    setOpenFailed(null);
    (async () => {
      try {
        if (idParam) {
          const { listing: l } = await apiGet<{ listing: NewListing }>(`/admin/new-listings/${idParam}`);
          if (cancelled) return;
          setListing(l);
          setFields(fieldsOf(l));
          chosenPhotos.current.clear();
          setPhotos(l.photos.map((path, i) => ({ key: path, path, preview: l.photoUrls?.[i] ?? null, state: "ready" })));
          setProblems([]);
          if (l.status === "published" && l.productId) setDone({ status: "published", productId: l.productId, ebay: l.target === "base" ? "not_requested" : "drafting" });
        } else {
          setListing(null);
          setFields(connectedRef.current ? { ...EMPTY_FIELDS, target: defaultTarget(connectedRef.current) } : EMPTY_FIELDS);
          chosenPhotos.current.clear();
          setPhotos([]);
          setDone(null);
          setProgress(null);
          const { listings } = await apiGet<{ listings: NewListing[] }>("/admin/new-listings");
          if (!cancelled) setUnfinished(listings.filter((l) => l.status !== "published"));
        }
      } catch (err) {
        if (cancelled) return;
        if (idParam) setOpenFailed(apiErrorText(err));
        else setError(apiErrorText(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, idParam, attempt]);

  // Which channels are connected: a BASE-only or eBay-only seller starts on their own channel,
  // and a choice that needs an unconnected one says so before publishing.
  useEffect(() => {
    if (!ready) return;
    apiGet<{ base: boolean; ebay: boolean }>("/admin/oauth/status")
      .then((c) => {
        const conn = { base: !!c.base, ebay: !!c.ebay };
        connectedRef.current = conn;
        setConnected(conn);
        // Only a fresh, untouched form follows the connections; a saved draft keeps its choice.
        if (!dirty.current) setFields((f) => (f === EMPTY_FIELDS ? { ...f, target: defaultTarget(conn) } : f));
      })
      .catch(() => setConnected(null));
  }, [ready]);

  // The shop's BASE template, read once, to show what will be added to the description.
  useEffect(() => {
    if (!ready) return;
    apiGet<{ templates: ListingTemplate[] }>("/admin/templates")
      .then(({ templates }) => setBaseTemplate(templates.find((t) => t.channel === "base") ?? null))
      .catch(() => setBaseTemplate(null));
    apiGet<{ layout: { layout: string } | null }>("/admin/templates/layout")
      .then(({ layout }) => setHasLayout(layout !== null))
      .catch(() => setHasLayout(false));
  }, [ready]);

  const editable = listing ? listing.editable : true;
  const readyPaths = photos.filter((p) => p.state === "ready" && p.path).map((p) => p.path!);
  const uploading = photos.some((p) => p.state === "uploading");

  const save = useCallback(
    async (id: string, f: Fields, ph: Photo[]): Promise<NewListing | null> => {
      const price = toInt(f.price);
      const stock = toInt(f.stock);
      const cost = toInt(f.cost);
      if (Number.isNaN(price) || Number.isNaN(stock) || Number.isNaN(cost)) {
        setProblems([{ field: "priceJpy", message: "金額と在庫数は数字で入力してください。" }]);
        setAutosave({ state: "failed", reason: "金額か在庫数に、数字として読めないところがあります。", again: false });
        return null;
      }
      const { listing: saved } = await apiPost<{ listing: NewListing }>(`/admin/new-listings/${id}`, patchOf(f, ph));
      dirty.current = onScreen.current.fields !== f || onScreen.current.photos !== ph;
      setAutosave({ state: dirty.current ? "waiting" : "saved" });
      setListing(saved);
      return saved;
    },
    [],
  );

  /** The draft on screen, made by the first photo or the first words, whichever comes first. */
  const ensureListing = useCallback(async (): Promise<NewListing> => {
    if (listing) return listing;
    creating.current ??= apiPost<{ listing: NewListing }>("/admin/new-listings").then(
      ({ listing: created }) => {
        shownId.current = created.id;
        setListing(created);
        router.replace(`/products/new?id=${created.id}`, { scroll: false });
        return created;
      },
      (err: unknown) => {
        creating.current = null;
        throw err;
      },
    );
    return creating.current;
  }, [listing, router]);

  // Saved as the seller goes, so nothing typed is lost if the tab closes.
  useEffect(() => {
    if (!editable || !dirty.current || uploading || publishing) return;
    const timer = setTimeout(() => {
      ensureListing()
        .then((l) => save(l.id, fields, photos))
        .catch((err) => setAutosave(autosaveFailure(err)));
    }, 1200);
    return () => clearTimeout(timer);
  }, [ensureListing, editable, fields, photos, uploading, publishing, save, retry]);

  // No connection, or the server had a bad moment: tried again by itself, at once when the connection is back.
  const tryAgain = autosave?.state === "failed" && autosave.again;
  useEffect(() => {
    if (!tryAgain) return;
    const again = () => setRetry((n) => n + 1);
    const timer = setInterval(again, 10_000);
    window.addEventListener("online", again);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", again);
    };
  }, [tryAgain]);

  function touched() {
    dirty.current = true;
    setAutosave({ state: "waiting" });
  }

  function change<K extends keyof Fields>(key: K, value: Fields[K]) {
    touched();
    // What eBay needs is read from these: a change means checking again.
    if (key === "titleJa" || key === "descriptionJa" || key === "conditionKey" || key === "target") setEbayReady(null);
    setFields((f) => ({ ...f, [key]: value }));
    setProblems((ps) => ps.filter((p) => !(key === "price" ? p.field === "priceJpy" : key === "stock" ? p.field === "stock" : p.field === key)));
  }

  /** Saves what is on screen, then asks the server what eBay still needs for it. */
  async function checkEbay() {
    if (!listing) return;
    setCheckingEbay(true);
    setError(null);
    try {
      if (listing.editable && dirty.current) {
        const saved = await save(listing.id, fields, photos);
        if (!saved) return;
      }
      const { readiness } = await apiGet<{ readiness: EbayReadiness }>(`/admin/new-listings/${listing.id}/ebay-check`);
      setEbayReady(readiness);
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setCheckingEbay(false);
    }
  }

  async function answerEbay(answers: { words: Record<string, string>; aspects: Record<string, string> }) {
    if (!listing) return;
    setCheckingEbay(true);
    setError(null);
    try {
      const { readiness } = await apiPost<{ readiness: EbayReadiness }>(`/admin/new-listings/${listing.id}/ebay-answers`, answers);
      setEbayReady(readiness);
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setCheckingEbay(false);
    }
  }

  /** The description put into the shop's 書き方 by the server's rules; the seller can undo it. */
  async function tidy() {
    setTidying(true);
    setTidyNote(null);
    try {
      const before = fields.descriptionJa;
      const { description } = await apiPost<{ description: string }>("/admin/templates/layout/apply", {
        description: before,
        conditionKey: fields.conditionKey,
      });
      if (description === before) {
        setTidyNote("もう書き方どおりです。");
      } else {
        change("descriptionJa", description);
        setBeforeTidy(before);
        setTidyNote(
          fields.conditionKey
            ? "お店の書き方に合わせました。内容を確かめてください。"
            : "お店の書き方に合わせました。商品の状態を選んでから、もう一度押すと「状態」にも入ります。",
        );
      }
    } catch (err) {
      setTidyNote(apiErrorText(err));
    } finally {
      setTidying(false);
    }
  }

  async function addFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setError(null);
    const room = MAX_PHOTOS - photos.length;
    const chosen = Array.from(files).slice(0, Math.max(0, room));
    if (chosen.length < files.length) setError(`写真は${MAX_PHOTOS}枚までです。最初の${chosen.length}枚を追加します。`);
    if (fileInput.current) fileInput.current.value = "";
    if (chosen.length === 0) return;
    const added = chosen.map((file): ChosenPhoto => ({ key: `chosen-${++chosenCount.current}`, file }));
    for (const p of added) chosenPhotos.current.set(p.key, p);
    // On screen at once: without a connection they wait there to be sent again.
    setPhotos((ps) => [...ps, ...added.map((p): Photo => ({ key: p.key, path: null, preview: URL.createObjectURL(p.file), state: "uploading" }))]);
    setProblems((ps) => ps.filter((p) => p.field !== "photos"));
    await send(added);
  }

  async function send(list: ChosenPhoto[]) {
    const keys = new Set(list.map((p) => p.key));
    const waiting = (p: Photo) => keys.has(p.key) && p.state === "uploading";
    setPhotos((ps) => ps.map((p) => (keys.has(p.key) ? { ...p, state: "uploading" } : p)));
    try {
      const takeSlots = async (count: number) => {
        const { id } = await ensureListing();
        return (await apiPost<{ slots: UploadSlot[] }>(`/admin/new-listings/${id}/photos`, { count })).slots;
      };
      await sendPhotos(list, takeSlots, (key, end) => {
        if (!chosenPhotos.current.has(key)) return; // taken off meanwhile, or another draft is open
        if (end.state === "ready") {
          chosenPhotos.current.delete(key);
          touched();
        }
        setPhotos((ps) => ps.map((p) => (p.key === key ? { ...p, ...end } : p)));
      });
    } catch (err) {
      // Without a connection the photos themselves say so: opening the page again, as the usual words advise, would lose them.
      if (!isConnectionLost(err)) setError(apiErrorText(err));
      // A decision (the month's photos are used up) stays the same however often they are sent.
      const again = againCanHelp(err) || (err as { status?: unknown }).status === 401;
      setPhotos((ps) => (again ? ps.map((p) => (waiting(p) ? { ...p, state: "failed" } : p)) : ps.filter((p) => !waiting(p))));
    }
  }

  function sendAgain() {
    setError(null);
    const failed = new Set(photos.filter((p) => p.state === "failed").map((p) => p.key));
    void send([...chosenPhotos.current.values()].filter((p) => failed.has(p.key)));
  }

  function movePhoto(index: number, by: -1 | 1) {
    touched();
    setPhotos((ps) => {
      const next = [...ps];
      const [moved] = next.splice(index, 1);
      next.splice(index + by, 0, moved!);
      return next;
    });
  }

  function removePhoto(key: string) {
    touched();
    chosenPhotos.current.delete(key);
    setPhotos((ps) => ps.filter((p) => p.key !== key));
  }

  /** What stopped the listing is brought on screen: the button sits far below it on a phone. */
  function bringUp(selector: string) {
    setTimeout(() => document.querySelector(selector)?.scrollIntoView({ block: "center", behavior: "smooth" }), 50);
  }

  function showProblems(found: ListingProblem[]) {
    setProblems(found);
    bringUp("[data-problem]");
  }

  async function publish() {
    setError(null);
    if (!listing && !dirty.current) return showProblems([{ field: "photos", message: "写真を選んでください。商品名から書き始めてもかまいません。" }]);
    if (editable && pendingAnswers.current) {
      const result = pendingAnswers.current();
      setProblems([{ field: "descriptionJa", message: answersHeldText(result, "出品する") }]);
      return bringUp(result === "added" ? "[data-problem]" : ".photo-draft-questions [role=alert]");
    }
    setProblems([]);
    setPublishing(true);
    setProgress(null);
    let opened: NewListing | null = listing;
    try {
      const listing = (opened = await ensureListing());
      if (listing.editable) {
        const saved = await save(listing.id, fields, photos);
        if (!saved) return bringUp("[data-problem]");
        if (saved.problems.length > 0) return showProblems(saved.problems);
      }
      // Each call goes as far as it can; carry on until the item is listed.
      for (let round = 0; round < 12; round++) {
        const result = await apiPost<PublishResult>(`/admin/new-listings/${listing.id}/publish`);
        setProgress(result);
        if (result.status === "published") {
          setDone(result);
          return;
        }
        if (result.status === "partial") {
          // One site is through and stays so; the other is shown with why, to carry on later.
          setError(`一部のサイトだけ出品できました。${partialLines(result).join(" ")} 「続きから出品する」で、止まったサイトだけをやり直します。`);
          const r = await apiGet<{ listing: NewListing }>(`/admin/new-listings/${listing.id}`);
          setListing(r.listing);
          bringUp(".new-listing-error");
          return;
        }
      }
      bringUp(".new-listing-error");
      setError("時間がかかっています。少し待ってからもう一度「出品する」を押すと続きから再開します。");
    } catch (err) {
      const message = apiErrorText(err);
      bringUp(".new-listing-error");
      try {
        const parsed = JSON.parse((err as Error).message) as { error?: string; problems?: ListingProblem[] };
        if (parsed.problems?.length) setProblems(parsed.problems);
        // eBay still needs something: show the questions right away.
        if (opened && parsed.error === "ebay_info_needed") {
          apiGet<{ readiness: EbayReadiness }>(`/admin/new-listings/${opened.id}/ebay-check`)
            .then((r) => {
              setEbayReady(r.readiness);
              bringUp(".ebay-questions");
            })
            .catch(() => undefined);
        }
      } catch {
        // not JSON
      }
      setError(message);
      // The listing may now be on BASE (frozen) or failed: show it as it is.
      if (opened)
        apiGet<{ listing: NewListing }>(`/admin/new-listings/${opened.id}`)
          .then((r) => setListing(r.listing))
          .catch(() => undefined);
    } finally {
      setPublishing(false);
    }
  }

  async function discard() {
    if (!listing || !confirm("この下書きと写真を削除します。よろしいですか?")) return;
    try {
      await apiPost(`/admin/new-listings/${listing.id}/discard`);
      router.replace("/products/new");
    } catch (err) {
      setError(apiErrorText(err));
    }
  }

  const problemFor = (field: ListingProblem["field"]) => problems.find((p) => p.field === field)?.message;

  if (!ready || loading) {
    return (
      <>
        <Topbar />
        <div className="page">
          <SkeletonRows count={4} />
        </div>
      </>
    );
  }

  if (openFailed) {
    return (
      <>
        <Topbar />
        <div className="page new-listing">
          <PageHeader title="出品する" lead="書きかけの出品の続きです。" />
          <div className="card card-pad">
            <LoadFailed
              what="書きかけの出品を"
              onRetry={() => {
                shownId.current = null;
                setAttempt((n) => n + 1);
              }}
            />
            <p className="inventory-detail-hint">
              {openFailed} <Link href="/products/new">新しく書き始める</Link>
            </p>
          </div>
        </div>
      </>
    );
  }

  if (done) {
    return (
      <>
        <Topbar />
        <div className="page new-listing">
          <div className="card card-pad new-listing-done" role="status">
            <h1>出品しました</h1>
            <p>{publishProgressText(done, listing?.imagesAdded ?? photos.length, listing?.target ?? fields.target)}</p>
            <div className="new-listing-actions">
              <Link href={`/products/detail?id=${done.productId}`} className="button secondary">
                商品ページを見る
              </Link>
              <Link href="/products/new" className="button">
                続けて出品する
              </Link>
            </div>
          </div>
        </div>
      </>
    );
  }

  const readyCount = photos.filter((p) => p.state === "ready").length;
  const failedCount = photos.filter((p) => p.state === "failed").length;
  const photosWaiting = photosHeldBack(failedCount, photos.filter((p) => p.state === "unreadable").length);
  const heldBack = uploading ? null : (photosWaiting ?? problemsText(problems));

  return (
    <>
      <Topbar />
      <div className="page new-listing">
        <PageHeader title="出品する" lead="写真と、写真だけでは分からないこと(状態・価格)を入れるだけで、BASE にも eBay にも出品できます。" />

        {error && (
          <p className="new-listing-error" role="alert">
            {error}
          </p>
        )}

        {listing?.editable && listing.status === "failed" && listing.lastError && (
          <p className="new-listing-error">前回は出品できませんでした: {listing.lastError}</p>
        )}

        {listing && !listing.editable && listing.status !== "published" && (
          <div className="card card-pad new-listing-note">
            {listing.target === "both" && listing.productId
              ? "BASE と eBay への登録が途中まで進んでいます(出品できたサイトはそのままです)。"
              : `${listing.target === "ebay" ? "eBay" : "BASE"} への登録が途中まで進んでいます(写真 ${listing.imagesAdded} / ${listing.photos.length} 枚)。`}「続きから出品する」で残りを登録します。内容の変更は出品後に商品ページで行えます。
            {listing.lastError && <p className="new-listing-field-error">前回止まった理由: {listing.lastError}</p>}
          </div>
        )}

        <section className="card card-pad">
          <div className="new-listing-section-head">
            <h2>写真</h2>
            <span className="inventory-detail-hint">
              {photos.length} / {MAX_PHOTOS} 枚{uploading ? "・アップロード中…" : ""}
            </span>
          </div>
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => void addFiles(e.target.files)}
            aria-label="写真を選ぶ"
          />
          {photos.length === 0 ? (
            <button type="button" className="new-listing-photo-pick" disabled={!editable} onClick={() => fileInput.current?.click()}>
              <CameraIcon width={30} height={30} aria-hidden="true" />
              <span>写真を撮る・選ぶ</span>
              <small>1枚目が一覧に出る写真になります(最大{MAX_PHOTOS}枚)</small>
            </button>
          ) : (
            <ol className="new-listing-photos">
              {photos.map((p, i) => (
                <li key={p.key} data-state={p.state}>
                  {p.preview ? <img src={p.preview} alt={`写真 ${i + 1}`} /> : <span className="new-listing-photo-missing">写真 {i + 1}</span>}
                  {i === 0 && <span className="new-listing-photo-main">メイン</span>}
                  {p.state === "uploading" && <span className="new-listing-photo-state">送信中</span>}
                  {p.state === "failed" && <span className="new-listing-photo-state bad">未送信</span>}
                  {p.state === "unreadable" && <span className="new-listing-photo-state bad">読めない</span>}
                  {editable && (
                    <div className="new-listing-photo-tools">
                      <button type="button" className="ghost" disabled={i === 0} onClick={() => movePhoto(i, -1)} aria-label={`写真 ${i + 1} を前へ`}>
                        ←
                      </button>
                      <button type="button" className="ghost" onClick={() => removePhoto(p.key)} aria-label={`写真 ${i + 1} を外す`}>
                        ×
                      </button>
                      <button type="button" className="ghost" disabled={i === photos.length - 1} onClick={() => movePhoto(i, 1)} aria-label={`写真 ${i + 1} を後ろへ`}>
                        →
                      </button>
                    </div>
                  )}
                </li>
              ))}
              {editable && photos.length < MAX_PHOTOS && (
                <li className="new-listing-photo-add">
                  <button type="button" className="ghost" onClick={() => fileInput.current?.click()} aria-label="写真を追加">
                    <CameraIcon aria-hidden="true" />
                    追加
                  </button>
                </li>
              )}
            </ol>
          )}
          {!uploading && photosWaiting && <p className="new-listing-field-error">{photosWaiting}</p>}
          {!uploading && failedCount > 0 && (
            <button type="button" className="secondary" onClick={sendAgain}>
              もう一度送る
            </button>
          )}
          {problemFor("photos") && <p className="new-listing-field-error" data-problem="">{problemFor("photos")}</p>}
        </section>

        {editable && (
          <PhotoDraftPanel
            draftUrl={listingId ? `/admin/new-listings/${listingId}/photo-draft` : null}
            cacheKey={listingId ? photoDraftCacheKey(listingId, readyPaths) : null}
            photoCount={readyPaths.length}
            disabled={uploading || publishing}
            titleJa={fields.titleJa}
            descriptionJa={fields.descriptionJa}
            beforeDraft={async () => (listingId ? (await save(listingId, fields, photos)) !== null : false)}
            onFillEmpty={(draft) => {
              touched();
              setFields((f) => fillEmptyFromDraft(f, draft));
            }}
            onReplace={(field, value) => change(field, value)}
            pending={pendingAnswers}
          />
        )}

        <section className="card card-pad new-listing-form">
          <label>
            商品名
            <input type="text" value={fields.titleJa} disabled={!editable} onChange={(e) => change("titleJa", e.target.value)} placeholder="例: PS4 ストリートファイター6" />
          </label>
          {problemFor("titleJa") && <p className="new-listing-field-error" data-problem="">{problemFor("titleJa")}</p>}

          <fieldset disabled={!editable}>
            <legend>商品の状態</legend>
            <div className="new-listing-chips" role="radiogroup" aria-label="商品の状態">
              {CONDITIONS.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  role="radio"
                  aria-checked={fields.conditionKey === c.key}
                  className="new-listing-chip"
                  onClick={() => change("conditionKey", c.key)}
                >
                  {c.label}
                </button>
              ))}
            </div>
            {problemFor("conditionKey") && <p className="new-listing-field-error" data-problem="">{problemFor("conditionKey")}</p>}
          </fieldset>

          <div className="new-listing-row">
            <label>
              価格(円・税込)
              <input type="text" inputMode="numeric" value={fields.price} disabled={!editable} onChange={(e) => change("price", e.target.value)} placeholder="3500" />
            </label>
            <label>
              在庫数
              <input type="text" inputMode="numeric" value={fields.stock} disabled={!editable} onChange={(e) => change("stock", e.target.value)} />
            </label>
          </div>
          {(problemFor("priceJpy") || problemFor("stock")) && <p className="new-listing-field-error" data-problem="">{problemFor("priceJpy") ?? problemFor("stock")}</p>}

          <label>
            商品説明(任意)
            <textarea rows={4} value={fields.descriptionJa} disabled={!editable} onChange={(e) => change("descriptionJa", e.target.value)} placeholder="付属品、動作確認の有無、気になる点など" />
          </label>
          {problemFor("descriptionJa") && <p className="new-listing-field-error" data-problem="">{problemFor("descriptionJa")}</p>}
          {hasLayout ? (
            <div className="new-listing-tidy">
              <button type="button" className="secondary" disabled={!editable || tidying || !fields.descriptionJa.trim()} onClick={() => void tidy()}>
                {tidying ? "整えています…" : "お店の書き方に合わせて整える"}
              </button>
              {beforeTidy !== null && (
                <button
                  type="button"
                  className="ghost"
                  disabled={!editable}
                  onClick={() => {
                    change("descriptionJa", beforeTidy);
                    setBeforeTidy(null);
                    setTidyNote(null);
                  }}
                >
                  元に戻す
                </button>
              )}
              {tidyNote && <p className="inventory-detail-hint">{tidyNote}</p>}
            </div>
          ) : (
            <p className="inventory-detail-hint">
              説明の並べ方(書き方)を <Link href="/templates">定型文と書き方</Link> で決めておくと、ボタン一つで整えられます。
            </p>
          )}
          <p className="inventory-detail-hint">選んだ状態は「【商品の状態】…」として説明の最後に入ります(書き方に「状態」があるときはそこに入ります)。</p>
          {baseTemplate ? (
            <div className="new-listing-template">
              <label className="new-listing-check">
                <input type="checkbox" checked={fields.useTemplate} disabled={!editable} onChange={(e) => change("useTemplate", e.target.checked)} />
                お店の定型文を説明の最後に付ける
              </label>
              {fields.useTemplate && <pre className="new-listing-template-body">{baseTemplate.body}</pre>}
              <Link href="/templates" className="inventory-detail-hint">
                定型文を変える
              </Link>
            </div>
          ) : baseTemplate === null ? (
            <p className="inventory-detail-hint">
              送料・発送の案内など毎回書く文は <Link href="/templates">定型文</Link> に登録すると自動で付きます。
            </p>
          ) : null}

          <fieldset disabled={!editable}>
            <legend>出品先</legend>
            {TARGETS.map((t) => {
              const missing = missingChannels(t.key, connected);
              return (
                <label key={t.key} className="new-listing-target">
                  <input type="radio" name="target" checked={fields.target === t.key} onChange={() => change("target", t.key)} />
                  <span>
                    <strong>{t.label}</strong>
                    <small>{t.hint}</small>
                    {missing.length > 0 && (
                      <small className="new-listing-field-error">
                        {missing.join(" と ")} がまだ接続されていません。<Link href="/onboarding/">接続する</Link>まで、この出品先は待機になります。
                      </small>
                    )}
                  </span>
                </label>
              );
            })}
          </fieldset>

          <label>
            仕入れ値(円・任意)
            <input type="text" inputMode="numeric" value={fields.cost} disabled={!editable} onChange={(e) => change("cost", e.target.value)} placeholder="利益の計算に使います" />
          </label>
        </section>

        {editable && fields.target !== "base" && (
          <EbayQuestions
            key={listingId ?? "new"}
            readiness={ebayReady}
            checking={checkingEbay}
            disabled={!listing || publishing || uploading}
            onCheck={() => void checkEbay()}
            onAnswer={(a) => void answerEbay(a)}
          />
        )}

        <div className="new-listing-submit">
          {/* In the bar that stays in sight: at the end of the page nobody typing at the top would see it. */}
          {editable && autosave?.state === "failed" && (
            <p className="new-listing-autosave new-listing-field-error" role="alert">
              {autosaveText(autosave)}
            </p>
          )}
          {publishing && (
            <p className="new-listing-progress" role="status">
              {publishProgressText(progress, readyCount, fields.target)}
            </p>
          )}
          {!publishing && heldBack && (
            <p className="new-listing-field-error" role="status">
              {heldBack}
            </p>
          )}
          <button type="button" disabled={publishing || uploading || photosWaiting !== null} onClick={() => void publish()}>
            {publishing ? "出品しています…" : uploading ? "写真を送っています…" : listing && !listing.editable ? "続きから出品する" : "出品する"}
          </button>
        </div>

        {editable && autosave && autosave.state !== "failed" && (
          <p className="new-listing-autosave inventory-detail-hint" role="status">
            {autosaveText(autosave)}
          </p>
        )}
        {editable && <p className="inventory-detail-hint">入れた内容は自動で保存されます。途中で閉じても、「出品する」を開くと下の「書きかけの出品」から続けられます。</p>}

        {listing?.editable && (
          <button type="button" className="ghost new-listing-discard" disabled={publishing} onClick={() => void discard()}>
            この下書きを削除
          </button>
        )}

        {!listing && unfinished && unfinished.length > 0 && (
          <section className="card card-pad">
            <h2 className="new-listing-subhead">書きかけの出品</h2>
            <ul className="new-listing-unfinished">
              {unfinished.map((l) => (
                <li key={l.id}>
                  <Link href={`/products/new?id=${l.id}`}>
                    {l.titleJa || "(商品名なし)"}
                    <span className="inventory-detail-hint">
                      {l.onBase || (l.productId && l.status !== "published") ? "登録の途中" : l.status === "failed" ? "出品できませんでした" : `写真 ${l.photos.length} 枚`}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}

export default function NewListingRoute() {
  return (
    <Suspense fallback={<SkeletonRows />}>
      <NewListingPage />
    </Suspense>
  );
}
