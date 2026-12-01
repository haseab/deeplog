"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { Toaster } from "sonner";

const ThemedToaster = () => {
  const { theme = "system" } = useTheme();

  const [mobile, setMobile] = React.useState(false);
  React.useEffect(() => {
    const media = window.matchMedia("(max-width: 767px)");
    const update = () => setMobile(media.matches);
    update(); media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return (
    <Toaster
      theme={theme as "light" | "dark" | "system"}
      className="toaster group"
      position={mobile ? "top-center" : "bottom-right"}
      offset={mobile ? 12 : 24}
      mobileOffset={12}
      visibleToasts={mobile ? 1 : 3}
      closeButton
      style={
        {
          ...(mobile ? { zIndex: 40 } : {}),
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--error-bg": "var(--destructive)",
          "--error-text": "var(--destructive-foreground)",
          "--error-border": "var(--destructive)",
        } as React.CSSProperties
      }
      toastOptions={{
        style: {
          border: "1px solid var(--normal-border)",
        },
        classNames: {
          error: "error-toast",
          success: "success-toast mobile-quiet-toast",
          warning: "warning-toast",
          info: "info-toast",
        },
      }}
    />
  );
};

export { ThemedToaster as Toaster };
