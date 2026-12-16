import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { MobileNavProvider } from "@/components/MobileNav";
import { MobileBottomNav } from "@/components/MobileBottomNav";
import { Sidebar } from "@/components/Sidebar";
import { SidebarBackdrop } from "@/components/SidebarBackdrop";
import { ToastProvider } from "@/components/Toast";

export const metadata: Metadata = {
  title: "BASE eBay Sync 管理画面",
  description: "BASE / eBay 商品・在庫同期管理画面",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <ToastProvider>
          <MobileNavProvider>
            <div className="app-shell">
              <Sidebar />
              <SidebarBackdrop />
              <div className="app-main">{children}</div>
              <MobileBottomNav />
            </div>
          </MobileNavProvider>
        </ToastProvider>
      </body>
    </html>
  );
}
