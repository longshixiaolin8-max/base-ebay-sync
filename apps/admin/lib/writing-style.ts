/**
 * 商品説明の書き方 on the screens. The rules live on the server (writing-style.ts in core);
 * the screens only show a layout and ask the server to apply it.
 */

export interface LayoutView {
  layout: string;
  fields: string[];
  updatedAt: string;
}

export interface LayoutProposal {
  layout: string;
  closing: string;
  ebay: string;
}

const SAMPLE: Record<string, string> = {
  本文: "(商品ごとの説明がここに入ります)",
  ブランド: "(ブランド)",
  型番: "(型番)",
  サイズ: "(サイズ)",
  素材: "(素材)",
  色: "(色)",
  付属品: "(付属品)",
  状態: "(選んだ状態と、傷などの説明)",
  補足: "(補足)",
};

/** A layout as a buyer would see it, with what goes in each blank in brackets. */
export function previewLayout(layout: string): string {
  return layout.replace(/\{([^}]{1,10})\}/g, (m, name: string) => SAMPLE[name] ?? m);
}
