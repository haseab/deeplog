"use client";

import Image from "next/image";
import { deepLogFrontendHost } from "@/lib/frontend-runtime";

export function TrackerLayout({ isFullscreen, isTransitioning = false, settings, children }: {
  isFullscreen: boolean;
  isTransitioning?: boolean;
  settings?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
      <main
        className={`flex min-h-0 ${deepLogFrontendHost().viewport === "container" ? "h-full overflow-hidden md:overflow-visible" : "h-dvh"} flex-col bg-background md:block md:h-auto md:min-h-screen transition-all duration-500 ${
          isTransitioning ? "opacity-0 scale-95" : "opacity-100 scale-100"
        }`}
      >
        <div className="container mx-auto flex min-h-0 flex-1 flex-col px-3 pt-2 pb-0 md:block md:py-8 md:px-4 max-w-7xl">
        {!isFullscreen && (
          <div className="hidden md:flex flex-wrap justify-between items-center gap-2 mb-4">
            <div className={deepLogFrontendHost().hideAppTitle ? "hidden md:flex items-center space-x-2 mx-auto" : "flex items-center space-x-2 mx-auto"}>
              <Image
                src="/deeplog.svg"
                alt="deeplog Logo"
                width={28}
                height={28}
                className="dark:invert transition-transform duration-200 hover:scale-110"
              />
              <h1 className="text-xl md:text-2xl font-semibold tracking-tight text-foreground">
                DeepLog
              </h1>
            </div>
            <div className="flex items-center space-x-2">
              {settings}
            </div>
          </div>
        )}

        {children}
      </div>
    </main>
  );
}
