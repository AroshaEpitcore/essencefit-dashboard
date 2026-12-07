"use client";

import { Moon, Sun, LogOut, Menu, MessageCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/useAuth";
import NotificationCenter from "@/components/ui/NotificationCenter";

export default function Topbar({
  onToggleSidebar,
}: {
  onToggleSidebar: () => void;
}) {
  const [darkMode, setDarkMode] = useState(true);
  const [themeReady, setThemeReady] = useState(false);
  const [time, setTime] = useState<string>("");
  const [day, setDay] = useState<string>("");
  const router = useRouter();
  const { user, isAdmin, logout } = useAuth();

  // Update time and day every second
  useEffect(() => {
    const updateClock = () => {
      const now = new Date();
      setTime(
        now.toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
      );
      setDay(
        now.toLocaleDateString([], {
          weekday: "long",
        })
      );
    };
    updateClock();
    const interval = setInterval(updateClock, 1000);
    return () => clearInterval(interval);
  }, []);

  // Load saved theme preference once on mount (defaults to dark).
  useEffect(() => {
    const saved = localStorage.getItem("ef-admin-theme");
    if (saved === "light") setDarkMode(false);
    else if (saved === "dark") setDarkMode(true);
    setThemeReady(true);
  }, []);

  // Dark mode handler — apply the class and persist the choice.
  useEffect(() => {
    if (!themeReady) return;
    if (darkMode) document.documentElement.classList.add("dark");
    else document.documentElement.classList.remove("dark");
    localStorage.setItem("ef-admin-theme", darkMode ? "dark" : "light");
  }, [darkMode, themeReady]);

  function handleLogout() {
    logout();
    router.push("/login");
  }

  return (
    <header className="h-14 flex items-center justify-between bg-white/70 dark:bg-gray-900/70 backdrop-blur border-b px-2 sm:px-4 gap-2">
      {/* Left: Sidebar + Brand */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          onClick={onToggleSidebar}
          className="p-1.5 sm:p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
        >
          <Menu className="h-5 w-5" />
        </button>
        <h1 className="text-base sm:text-lg font-semibold text-gray-800 dark:text-gray-100">
          EssenceFit
        </h1>
      </div>

      {/* Middle: Marquee Announcement (hidden on small screens) */}
      <div className="flex-1 mx-4 overflow-hidden hidden md:block">
        <div className="whitespace-nowrap animate-marquee text-sm text-gray-700 dark:text-gray-300">
          ⚡ Welcome to EssenceFit! Manage all your inventory and finances with ease. Check out the latest updates and reports.
        </div>
      </div>

      {/* Right: Clock + User + Dark Mode + Logout */}
      <div className="flex items-center gap-1 sm:gap-4 shrink-0">
        {user && (
          <div className="hidden sm:flex items-center gap-2 sm:gap-4">
            {/* Clock + Day (hidden on small screens) */}
            <div className="hidden sm:flex flex-col items-center text-gray-600 dark:text-gray-300 leading-tight">
              <span className="text-sm font-mono">{time}</span>
              <span className="text-xs text-gray-500 dark:text-gray-400">{day}</span>
            </div>

            {/* User info */}
            <div className="text-right">
              <p className="text-sm font-medium text-gray-800 dark:text-gray-100">
                {user.Username}
              </p>
              <span
                className={`inline-block text-xs font-semibold px-2 py-0.5 rounded-full ${
                  isAdmin
                    ? "bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300"
                    : "bg-blue-100 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300"
                }`}
              >
                {user.Role}
              </span>
            </div>
          </div>
        )}

        {/* Notifications */}
        <NotificationCenter />
        {/* WhatsApp Inbox Icon */}
        <button
          onClick={() => router.push("/wa-inbox")}
          title="WhatsApp Inbox"
          className="p-1.5 sm:p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700 text-green-600 dark:text-green-400"
        >
          <MessageCircle className="h-5 w-5" />
        </button>

        {/* Dark mode toggle */}
        <button
          onClick={() => setDarkMode(!darkMode)}
          className="p-1.5 sm:p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-700"
        >
          {darkMode ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
        </button>

        {/* Logout */}
        <button
          onClick={handleLogout}
          className="p-1.5 sm:p-2 rounded-md hover:bg-gray-100 dark:hover:bg-gray-700 text-red-500"
        >
          <LogOut className="h-5 w-5" />
        </button>
      </div>

      {/* Marquee animation */}
      <style jsx>{`
        .animate-marquee {
          display: inline-block;
          padding-left: 100%;
          animation: marquee 30s linear infinite;
        }
        @keyframes marquee {
          0% {
            transform: translateX(0%);
          }
          100% {
            transform: translateX(-100%);
          }
        }
      `}</style>
    </header>
  );
}
