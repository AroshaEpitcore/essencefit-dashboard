"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { useAuth, ADMIN_ONLY_ROUTES } from "@/lib/useAuth";
import { getPendingWebOrderCount } from "@/app/(main)/web-orders/actions";
import {
  LayoutDashboard,
  Boxes,
  ShoppingCart,
  DollarSign,
  FileText,
  Settings,
  Users,
  Package,
  Receipt,
  Wallet,
  MessageCircle,
  LeafyGreen,
  Truck,
  RotateCcw,
  Layers2,
  ClipboardList,
  History,
  BarChart3,
  Palette,
  SendHorizonal,
  Printer,
  Shirt,
  Store,
  Globe,
  Star,
  Images,
  MessageSquareQuote,
  Radio,
  Megaphone,
  Activity,
  Coins,
} from "lucide-react";
import { Tooltip } from "react-tooltip";

const navItems = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/inventory", label: "Inventory", icon: Boxes },
  { href: "/stocks", label: "Stocks", icon: Package },
  { href: "/sales", label: "Sales", icon: Receipt },
  { href: "/orders", label: "Orders", icon: ShoppingCart },
  { href: "/web-orders", label: "Website Orders", icon: Globe },
  { href: "/wa-orders", label: "WhatsApp Orders", icon: MessageSquareQuote },
  { href: "/wa-inbox", label: "WhatsApp Inbox", icon: MessageCircle },
  { href: "/wa-campaigns", label: "WhatsApp Ad Campaign", icon: Megaphone },
  { href: "/wa-analytics", label: "WhatsApp Analytics", icon: BarChart3 },
  { href: "/catalog", label: "Storefront Catalog", icon: Store },
  { href: "/store-settings", label: "Store Settings", icon: Globe },
  { href: "/reviews", label: "Reviews", icon: Star },
  { href: "/store-gallery", label: "Gallery", icon: Images },
  { href: "/store-feedback", label: "Feedback", icon: MessageSquareQuote },
  { href: "/promos", label: "Promo Popups", icon: Megaphone },
  { href: "/dtf", label: "DTF Printing", icon: Printer },
  { href: "/dtf-orders", label: "DTF Orders", icon: Shirt },
  { href: "/print-jobs", label: "Print Jobs", icon: Printer },
  { href: "/order-logs", label: "Order Logs", icon: History },
  { href: "/invoices", label: "Invoices", icon: ClipboardList },
  { href: "/quotations", label: "Quotations", icon: FileText },
  { href: "/finance", label: "Finance", icon: DollarSign },
  { href: "/expenses", label: "Expenses", icon: Wallet },
  { href: "/returns", label: "Returns", icon: RotateCcw },
  { href: "/customers", label: "Customers", icon: Users },
  { href: "/color-requests", label: "Color Requests", icon: Palette },
  { href: "/suppliers", label: "Suppliers", icon: Truck },
  { href: "/reports", label: "Reports", icon: FileText },
  { href: "/item-profit", label: "Item Profit", icon: Coins },
  { href: "/analysis", label: "Analysis", icon: BarChart3 },
  { href: "/analytics", label: "Website Analytics", icon: Radio },
  { href: "/users", label: "Users", icon: Users },
  { href: "/stock-history", label: "Stock History", icon: Layers2 },
  { href: "/dispatch", label: "Dispatch", icon: SendHorizonal },
  { href: "/whatsapp", label: "Whatsapp", icon: MessageCircle },
  { href: "/settings", label: "Settings", icon: Settings },
  { href: "/health", label: "System Health", icon: Activity },
];

export default function Sidebar({
  collapsed,
  mobileOpen = false,
  onClose,
}: {
  collapsed: boolean;
  mobileOpen?: boolean;
  onClose?: () => void;
}) {
  const pathname = usePathname();
  const { isAdmin } = useAuth();

  // On mobile the sidebar is an off-canvas drawer and always shows full labels;
  // the collapsed (icon-only) rail is a desktop-only affordance.
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  const effectiveCollapsed = !isMobile && collapsed;

  // Pending website-orders count → red dot on the "Website Orders" item.
  const [pendingWeb, setPendingWeb] = useState(0);
  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    const tick = () =>
      getPendingWebOrderCount()
        .then((n) => { if (active) setPendingWeb(n); })
        .catch(() => {});
    tick();
    const id = setInterval(tick, 30_000);
    return () => { active = false; clearInterval(id); };
  }, [isAdmin]);

  const visibleItems = isAdmin
    ? navItems
    : navItems.filter(
        (item) => !ADMIN_ONLY_ROUTES.some((r) => item.href.startsWith(r))
      );

  return (
    <aside
      className={`fixed md:static inset-y-0 left-0 z-50 w-64 ${
        collapsed ? "md:w-16" : "md:w-64"
      } bg-[#0b1220] text-gray-100 flex flex-col transition-all duration-300 ease-in-out h-screen transform ${
        mobileOpen ? "translate-x-0" : "-translate-x-full"
      } md:translate-x-0`}
    >
      {/* --- Fixed Top Logo --- */}
      <div className="px-4 py-5 text-gray-100 font-bold text-xl flex items-center justify-center border-b border-gray-800 shrink-0">
        {effectiveCollapsed ? <LeafyGreen className="h-6 w-6 text-green-400" /> : "EssenceFit"}
      </div>

      {/* --- Scrollable Middle Navigation --- */}
      <nav className="flex-1 overflow-y-auto scrollbar-hide">
        <ul className="space-y-1 px-2 py-3">
          {visibleItems.map((item) => {
            const Icon = item.icon;
            const active =
              pathname === item.href || pathname.startsWith(`${item.href}/`);

            const linkClasses = `flex items-center gap-3 px-3 py-2 rounded-lg text-base font-medium transition-colors ${
              active
                ? "bg-gray-700 text-primary"
                : "text-gray-300 hover:bg-gray-700 hover:text-white"
            }`;

            // Red dot when there are pending website orders awaiting action.
            const showDot = item.href === "/web-orders" && pendingWeb > 0;

            return (
              <li key={item.href}>
                {effectiveCollapsed ? (
                  <>
                    <Link
                      href={item.href}
                      onClick={onClose}
                      className={`${linkClasses} justify-center relative`}
                      data-tooltip-id={`tooltip-${item.href}`}
                      data-tooltip-content={showDot ? `${item.label} — ${pendingWeb} pending` : item.label}
                    >
                      <Icon className="h-5 w-5" />
                      {showDot && (
                        <span className="absolute top-1 right-1 w-2.5 h-2.5 rounded-full bg-red-500 ring-2 ring-[#0b1220]" />
                      )}
                    </Link>
                    <Tooltip
                      id={`tooltip-${item.href}`}
                      place="right"
                      className="bg-black text-white px-2 py-1 rounded text-sm"
                    />
                  </>
                ) : (
                  <Link href={item.href} onClick={onClose} className={linkClasses}>
                    <Icon className="h-5 w-5" />
                    {item.label}
                    {showDot && (
                      <span className="ml-auto inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-red-500 text-white text-xs font-bold">
                        {pendingWeb}
                      </span>
                    )}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      </nav>

      {/* --- Fixed Footer --- */}
      <div className="p-3 border-t border-gray-800 text-center text-xs text-gray-500">
        {effectiveCollapsed ? "EF" : "EssenceFit © 2026"}
      </div>

      {/* --- Hidden Scrollbar CSS --- */}
      <style jsx>{`
        .scrollbar-hide {
          scrollbar-width: none; /* Firefox */
          -ms-overflow-style: none; /* IE/Edge */
        }
        .scrollbar-hide::-webkit-scrollbar {
          display: none; /* Chrome/Safari */
        }
      `}</style>
    </aside>
  );
}
