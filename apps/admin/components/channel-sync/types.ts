import type { ChannelSyncState } from "@ai-ec/core";

export interface ConnectionDetail {
  connected: boolean;
  externalAccountId: string | null;
  expiresAt: string | null;
  lastSyncedAt: string | null;
  state: ChannelSyncState;
  reasons: string[];
}

export interface ConnectionsResponse {
  base: ConnectionDetail;
  ebay: ConnectionDetail;
  // Unused here: Settings > 接続 shows it.
  shopify: ConnectionDetail;
}

export interface SyncJobRow {
  id: string;
  type: string;
  productId: string | null;
  productTitle: string | null;
  productSku: string | null;
  status: "pending" | "completed" | "failed";
  attempts: number;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/** Of everything sent, however many of them the list holds. */
export interface SyncJobCounts {
  all: number;
  pending: number;
  completed: number;
  failed: number;
}
