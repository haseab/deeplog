"use client";

import {
  useState,
  useEffect,
  useMemo,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import {
  Dialog,
  DialogContent,
  DialogTrigger,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { BbAnalyticsSettings } from "@/components/bb-analytics-settings";
import { RecentTimerSyncSettings } from "@/components/recent-timer-sync-settings";
import { KeyboardShortcutSettings } from "@/components/keyboard-shortcut-settings";
import { Settings, Keyboard, Eye, EyeOff, Key, AlertTriangle, LayoutGrid, Shield, Check, ChevronsUpDown, Search, ChevronDown } from "lucide-react";
import { toast } from "@/lib/toast";
import { useTheme } from "next-themes";
import { useEncryptionContext } from "@/contexts/encryption-context";
import { PinDialog } from "@/components/pin-dialog";
import { useFrontendConnection } from "@/lib/frontend-runtime";
import { useTimezonePreference } from "@/hooks/use-timezone-preference";

interface AppSettingsProps {
  showLimitlessKey?: boolean;
  showTogglKey?: boolean;
  onResetCredentials?: () => void;
}

type SettingsSection = "general" | "api-keys" | "danger-zone" | "shortcuts" | "recent-sync";
type TimeZoneChoice = { value: string; label: string };

export function AppSettings({
  showLimitlessKey = false,
  showTogglKey = false,
  onResetCredentials
}: AppSettingsProps) {
  const bbConnection = useFrontendConnection(showTogglKey);
  const [isOpen, setIsOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<SettingsSection>("general");
  const previousTitleRef = useRef<string | null>(null);
  useEffect(() => {
    if (bbConnection.openSettings) { setActiveSection("api-keys"); setIsOpen(true); }
  }, [bbConnection.openSettings]);
  const { theme, setTheme } = useTheme();
  const {
    mode: timezoneMode,
    timeZone,
    deviceTimeZone,
    profileTimeZone,
    setMode: setTimezoneMode,
    setTimeZone,
  } = useTimezonePreference();
  const [mounted, setMounted] = useState(false);
  const [isTimeZoneOpen, setIsTimeZoneOpen] = useState(false);
  const [timeZoneSearch, setTimeZoneSearch] = useState("");
  const [activeTimeZoneIndex, setActiveTimeZoneIndex] = useState(0);
  const timeZoneListRef = useRef<HTMLDivElement>(null);
  const timeZoneOptionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const timeZoneOptions = useMemo(() => {
    const intlWithSupportedValues = Intl as typeof Intl & {
      supportedValuesOf?: (key: "timeZone") => string[];
    };
    const supported = intlWithSupportedValues.supportedValuesOf?.("timeZone") ?? [];
    return Array.from(new Set([...supported, "UTC", deviceTimeZone])).sort();
  }, [deviceTimeZone]);
  const selectedTimeZoneValue =
    timezoneMode === "profile" && profileTimeZone
      ? "profile"
      : timezoneMode === "custom"
        ? `timezone:${timeZone}`
        : "device";
  const visibleTimeZoneChoices = useMemo<TimeZoneChoice[]>(() => {
    const query = timeZoneSearch.trim().toLowerCase();
    const matches = (value: string) =>
      !query || value.toLowerCase().replaceAll("_", " ").includes(query);
    const choices: TimeZoneChoice[] = [
      {
        value: "device",
        label: `${deviceTimeZone} (Recommended)`,
      },
    ];

    if (
      profileTimeZone &&
      matches(`${profileTimeZone} Toggl profile`)
    ) {
      choices.push({
        value: "profile",
        label: `${profileTimeZone} (Toggl profile)`,
      });
    }

    choices.push(
      ...timeZoneOptions
        .filter(
          (option) => option !== deviceTimeZone && matches(option)
        )
        .map((option) => ({
          value: `timezone:${option}`,
          label: option,
        }))
    );
    return choices;
  }, [deviceTimeZone, profileTimeZone, timeZoneOptions, timeZoneSearch]);

  useEffect(() => {
    if (!isTimeZoneOpen) return;
    timeZoneOptionRefs.current[activeTimeZoneIndex]?.scrollIntoView({
      block: "nearest",
    });
  }, [activeTimeZoneIndex, isTimeZoneOpen]);

  // API Keys
  const [limitlessApiKey, setLimitlessApiKey] = useState("");
  const [togglSessionToken, setTogglSessionToken] = useState("");
  const [todoistApiKey, setTodoistApiKey] = useState("");
  const [openaiApiKey, setOpenaiApiKey] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [isAdminAuthenticated, setIsAdminAuthenticated] = useState(false);

  const [showLimitlessApiKey, setShowLimitlessApiKey] = useState(false);
  const [showTogglToken, setShowTogglToken] = useState(false);
  const [showTodoistKey, setShowTodoistKey] = useState(false);
  const [showOpenaiKey, setShowOpenaiKey] = useState(false);
  const [showAdminPassword, setShowAdminPassword] = useState(false);

  // Toast duration setting
  const [toastDuration, setToastDuration] = useState(4000);

  // E2EE state
  const encryption = useEncryptionContext();
  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const [pinDialogMode, setPinDialogMode] = useState<"setup" | "verify" | "change">("setup");
  const [pinError, setPinError] = useState<string>("");

  useEffect(() => {
    setMounted(true);

    // Load settings from localStorage after mount
    if (typeof window !== "undefined") {
      if (showLimitlessKey) {
        setLimitlessApiKey(localStorage.getItem("limitless_api_key") || "");
      }
      if (showTogglKey) {
        setTogglSessionToken(localStorage.getItem("toggl_session_token") || "");
      }
      setTodoistApiKey(localStorage.getItem("todoist_api_key") || "");
      setOpenaiApiKey(localStorage.getItem("openai_api_key") || "");

      // Load and verify admin password
      const savedPassword = localStorage.getItem("admin_password");
      if (savedPassword) {
        setAdminPassword(savedPassword);
        // Verify the password hash
        (async () => {
          const encoder = new TextEncoder();
          const data = encoder.encode(savedPassword);
          const hashBuffer = await crypto.subtle.digest('SHA-256', data);
          const hashArray = Array.from(new Uint8Array(hashBuffer));
          const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

          const expectedHash = "a2ca63c171e9ef37a617b746e1fab6c1e90ba0089b92bccd7b7884a2e57fc68c";
          setIsAdminAuthenticated(hashHex === expectedHash);
        })();
      }

      // Load toast duration setting (default 4000ms)
      const savedDuration = localStorage.getItem("toast_duration");
      if (savedDuration) {
        setToastDuration(parseInt(savedDuration, 10));
      }
    }

    // Add keyboard shortcut for Cmd+Shift+, to open settings
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === ",") {
        e.preventDefault();
        setIsOpen(true);
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [showLimitlessKey, showTogglKey]);

  const handleThemeChange = (checked: boolean) => {
    const newTheme = checked ? "dark" : "light";
    setTheme(newTheme);
    toast.success(`Theme changed to ${newTheme} mode`);
  };

  const handleTimeZoneChange = (value: string) => {
    if (value === "profile") {
      setTimezoneMode("profile");
      if (profileTimeZone) toast.success(`Timezone set to ${profileTimeZone}`);
      setIsTimeZoneOpen(false);
      setTimeZoneSearch("");
      return;
    }

    const nextTimeZone = value.startsWith("timezone:")
      ? value.slice("timezone:".length)
      : deviceTimeZone;
    setTimeZone(nextTimeZone);
    toast.success(`Timezone set to ${nextTimeZone}`);
    setIsTimeZoneOpen(false);
    setTimeZoneSearch("");
  };

  const handleTimeZoneOpenChange = (open: boolean) => {
    setIsTimeZoneOpen(open);
    setTimeZoneSearch("");
    if (open) {
      const selectedIndex = visibleTimeZoneChoices.findIndex(
        (choice) => choice.value === selectedTimeZoneValue
      );
      setActiveTimeZoneIndex(Math.max(0, selectedIndex));
    }
  };

  const handleTimeZoneSearchKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement>
  ) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setActiveTimeZoneIndex((current) => {
        const lastIndex = visibleTimeZoneChoices.length - 1;
        if (lastIndex < 0) return 0;
        return Math.min(lastIndex, Math.max(0, current + direction));
      });
      return;
    }

    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActiveTimeZoneIndex(
        event.key === "Home" ? 0 : visibleTimeZoneChoices.length - 1
      );
      return;
    }

    if (event.key === "Enter") {
      const choice = visibleTimeZoneChoices[activeTimeZoneIndex];
      if (choice) {
        event.preventDefault();
        handleTimeZoneChange(choice.value);
      }
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      setIsTimeZoneOpen(false);
      setTimeZoneSearch("");
    }
  };

  const handleTimeZoneWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    // The settings dialog locks scrolling outside its own portal. The timezone
    // popover is another portal, so consume the wheel and scroll it explicitly.
    event.preventDefault();
    event.stopPropagation();
    const multiplier =
      event.deltaMode === 1
        ? 16
        : event.deltaMode === 2
          ? event.currentTarget.clientHeight
          : 1;
    event.currentTarget.scrollTop += event.deltaY * multiplier;
  };

  const handleToastDurationChange = (value: string) => {
    const duration = parseInt(value, 10);
    if (!isNaN(duration) && duration >= 0 && duration <= 10000) {
      setToastDuration(duration);
      localStorage.setItem("toast_duration", duration.toString());
      toast.success(`Toast duration set to ${duration / 1000}s`);
    }
  };

  const handleApiKeyChange = (key: string, value: string) => {
    localStorage.setItem(key, value);
    toast.success("API key saved");
    if (key === "toggl_session_token" && bbConnection.active) void bbConnection.reconnect(value);
  };

  const handleResetCredentials = () => {
    if (showLimitlessKey) {
      localStorage.removeItem("limitless_api_key");
    }
    if (showTogglKey) {
      localStorage.removeItem("toggl_session_token");
      localStorage.removeItem("toggl_api_key");
    }
    localStorage.removeItem("todoist_api_key");
    localStorage.removeItem("openai_api_key");
    toast.success("All credentials cleared");
    setIsOpen(false);
    if (onResetCredentials) {
      onResetCredentials();
    } else {
      window.location.reload();
    }
  };

  const handleE2EEToggle = (checked: boolean) => {
    if (checked) {
      // Enable E2EE - show PIN setup dialog
      setPinDialogMode("setup");
      setPinError("");
      setPinDialogOpen(true);
    } else {
      // Disable E2EE - require PIN verification
      setPinDialogMode("verify");
      setPinError("");
      setPinDialogOpen(true);
    }
  };

  const handlePinSuccess = (pin: string, newPin?: string) => {
    setPinError("");

    if (pinDialogMode === "setup") {
      const result = encryption.enableE2EE(pin);
      if (result.success) {
        toast.success("End-to-end encryption enabled");
        setPinDialogOpen(false);
      } else {
        setPinError(result.error || "Failed to enable encryption");
      }
    } else if (pinDialogMode === "verify") {
      // Verify PIN before disabling
      const result = encryption.disableE2EE(pin);
      if (result.success) {
        toast.success("End-to-end encryption disabled");
        setPinDialogOpen(false);
      } else {
        setPinError(result.error || "Failed to disable encryption");
      }
    } else if (pinDialogMode === "change" && newPin) {
      const result = encryption.changePin(pin, newPin);
      if (result.success) {
        toast.success("PIN changed successfully");
        setPinDialogOpen(false);
      } else {
        setPinError(result.error || "Failed to change PIN");
      }
    }
  };

  const handleChangePin = () => {
    setPinDialogMode("change");
    setPinError("");
    setPinDialogOpen(true);
  };

  const menuItems = [
    { id: "general" as const, label: "General", icon: LayoutGrid },
    { id: "recent-sync" as const, label: "Recent timer sync", icon: Check },
    { id: "shortcuts" as const, label: "Keyboard Shortcuts", icon: Keyboard },
    { id: "api-keys" as const, label: "API Keys", icon: Key },
    { id: "danger-zone" as const, label: "Danger Zone", icon: AlertTriangle },
  ];

  const settingsWindowTitle = useMemo(() => {
    switch (activeSection) {
      case "shortcuts":
        return "deeplog - Settings - Keyboard Shortcuts";
      case "api-keys":
        return "deeplog - Settings - API Keys";
      case "danger-zone":
        return "deeplog - Settings - Danger Zone";
      case "general":
      default:
        return "deeplog - Settings";
    }
  }, [activeSection]);

  useEffect(() => {
    if (typeof document === "undefined") return;

    const root = document.documentElement;
    if (isOpen) {
      if (!previousTitleRef.current) {
        previousTitleRef.current = document.title;
      }
      root.setAttribute("data-settings-open", "true");
      root.setAttribute("data-settings-title", settingsWindowTitle);
      document.title = settingsWindowTitle;
      return;
    }

    root.removeAttribute("data-settings-open");
    root.removeAttribute("data-settings-title");
    if (previousTitleRef.current) {
      document.title = previousTitleRef.current;
      previousTitleRef.current = null;
    }
  }, [isOpen, settingsWindowTitle]);

  useEffect(() => {
    return () => {
      if (typeof document === "undefined") return;
      const root = document.documentElement;
      root.removeAttribute("data-settings-open");
      root.removeAttribute("data-settings-title");
      if (previousTitleRef.current) {
        document.title = previousTitleRef.current;
        previousTitleRef.current = null;
      }
    };
  }, []);

  return (
    <TooltipProvider delayDuration={0}>
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DialogTrigger asChild>
            <Button variant="ghost" size="icon" aria-label="Settings" className="h-8 w-8">
              <Settings className="h-4 w-4" />
            </Button>
          </DialogTrigger>
        </TooltipTrigger>
        <TooltipContent side="left">
          Settings (⌘⇧,)
        </TooltipContent>
      </Tooltip>
      <DialogContent className="flex max-w-4xl flex-col gap-0 overflow-hidden rounded-2xl p-0 [&>button]:flex [&>button]:size-11 [&>button]:items-center [&>button]:justify-center [&>button]:right-2 [&>button]:top-2 [&>button]:rounded-full h-[min(88dvh,720px)] md:h-auto max-[768px]:w-[calc(100%-1.5rem)]">
        <DialogTitle className="sr-only">Settings</DialogTitle>
        <div className="shrink-0 border-b px-5 pb-4 pt-5 md:hidden">
          <p className="mb-3 text-sm font-semibold tracking-wide">Settings</p>
          <div className="relative">
            <select aria-label="Settings section" value={activeSection} onChange={event => setActiveSection(event.target.value as SettingsSection)} className="h-11 w-full appearance-none rounded-xl border bg-muted/30 py-2 pl-3 pr-10 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {menuItems.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            <ChevronDown aria-hidden="true" className="pointer-events-none absolute right-3 top-3.5 size-4 text-muted-foreground" />
          </div>
        </div>
        <div className="flex min-h-0 flex-1 flex-col md:h-[640px] md:max-h-[85dvh] md:flex-row">
          {/* Sidebar */}
          <div className="hidden shrink-0 border-r bg-muted/20 p-5 md:block md:w-52">
            <div className="mb-4 md:mb-6 hidden md:block">
              <h2 className="text-lg font-semibold">Settings</h2>
              <p className="text-xs text-muted-foreground mt-1">
                Manage your preferences
              </p>
            </div>
            <nav aria-label="Settings sections" className="flex flex-col gap-1">
              {menuItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    aria-current={activeSection === item.id ? "page" : undefined}
                    onClick={() => setActiveSection(item.id)}
                    className={`flex min-h-11 min-w-0 items-center gap-2 md:gap-3 px-3 py-2 rounded-lg text-left text-sm transition-colors md:w-full ${
                      activeSection === item.id
                        ? "bg-background text-foreground shadow-sm font-medium"
                        : "text-muted-foreground hover:text-foreground hover:bg-background/50"
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Content */}
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="p-5 md:p-8">
              {activeSection === "shortcuts" && <KeyboardShortcutSettings />}
              {activeSection === "recent-sync" && <RecentTimerSyncSettings />}
              {activeSection === "general" && (
                <div className="space-y-6">
                  <div>
                    <h3 className="text-xl font-semibold mb-1">General</h3>
                    <p className="text-sm text-muted-foreground">
                      Manage your general application preferences
                    </p>
                  </div>

                  <div className="space-y-6 pt-4">
                    <BbAnalyticsSettings />
                    {/* Theme Toggle */}
                    <div className="flex items-center justify-between p-4 rounded-lg border bg-card">
                      <div className="space-y-0.5">
                        <Label htmlFor="dark-mode" className="text-base font-medium">
                          Dark Mode
                        </Label>
                        <p className="text-sm text-muted-foreground">
                          Use dark theme across the application
                        </p>
                      </div>
                      {mounted && (
                        <Switch
                          id="dark-mode"
                          checked={theme === "dark"}
                          onCheckedChange={handleThemeChange}
                        />
                      )}
                    </div>

                    {/* Timezone Setting */}
                    <div className="space-y-3 p-4 rounded-lg border bg-card">
                      <div className="space-y-0.5">
                        <Label htmlFor="timezone" className="text-base font-medium">
                          Timezone
                        </Label>
                        <p className="text-sm text-muted-foreground">
                          Controls how dates and times are displayed and queried.
                        </p>
                      </div>
                      {mounted && (
                        <Popover
                          open={isTimeZoneOpen}
                          onOpenChange={handleTimeZoneOpenChange}
                        >
                          <PopoverTrigger asChild>
                            <Button
                              id="timezone"
                              variant="outline"
                              role="combobox"
                              aria-expanded={isTimeZoneOpen}
                              className="w-full justify-between font-normal"
                            >
                              <span className="truncate">
                                {timeZone}
                                {timezoneMode === "device"
                                  ? " (Recommended)"
                                  : timezoneMode === "profile"
                                    ? " (Toggl profile)"
                                    : ""}
                              </span>
                              <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent
                            align="start"
                            className="w-[var(--radix-popover-trigger-width)] p-0"
                          >
                            <div className="relative border-b p-2">
                              <Search className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                              <Input
                                autoFocus
                                value={timeZoneSearch}
                                onChange={(event) => {
                                  setTimeZoneSearch(event.target.value);
                                  setActiveTimeZoneIndex(0);
                                }}
                                onKeyDown={handleTimeZoneSearchKeyDown}
                                placeholder="Search timezones..."
                                aria-label="Search timezones"
                                role="combobox"
                                aria-expanded={true}
                                aria-controls="timezone-options"
                                aria-activedescendant={`timezone-option-${activeTimeZoneIndex}`}
                                className="pl-9"
                              />
                            </div>
                            <div
                              id="timezone-options"
                              ref={timeZoneListRef}
                              role="listbox"
                              aria-label="Timezones"
                              onWheelCapture={handleTimeZoneWheel}
                              className="max-h-64 touch-pan-y overflow-y-scroll overscroll-contain p-1 [scrollbar-gutter:stable]"
                            >
                              {visibleTimeZoneChoices.map((choice, index) => (
                                <button
                                  type="button"
                                  id={`timezone-option-${index}`}
                                  key={choice.value}
                                  ref={(element) => {
                                    timeZoneOptionRefs.current[index] = element;
                                  }}
                                  role="option"
                                  aria-selected={
                                    choice.value === selectedTimeZoneValue
                                  }
                                  tabIndex={-1}
                                  onMouseMove={() =>
                                    setActiveTimeZoneIndex(index)
                                  }
                                  onClick={() =>
                                    handleTimeZoneChange(choice.value)
                                  }
                                  className={`flex w-full items-center rounded-sm px-2 py-2 text-left text-sm ${
                                    activeTimeZoneIndex === index
                                      ? "bg-accent text-accent-foreground"
                                      : "hover:bg-accent hover:text-accent-foreground"
                                  }`}
                                >
                                  <Check
                                    className={`mr-2 h-4 w-4 shrink-0 ${
                                      choice.value === selectedTimeZoneValue
                                        ? "opacity-100"
                                        : "opacity-0"
                                    }`}
                                  />
                                  <span className="truncate">
                                    {choice.label}
                                  </span>
                                </button>
                              ))}
                            </div>
                          </PopoverContent>
                        </Popover>
                      )}
                      <p className="text-xs text-muted-foreground">
                        Active timezone: {timeZone}
                      </p>
                    </div>

                    {/* Toast Duration Setting */}
                    <div className="space-y-3 p-4 rounded-lg border bg-card">
                      <div>
                        <Label htmlFor="toast-duration" className="text-base font-medium">
                          Undo Toast Duration
                        </Label>
                        <p className="text-sm text-muted-foreground">
                          How long undo toasts stay visible (0-10 seconds)
                        </p>
                      </div>
                      <div className="flex items-center gap-4">
                        <Input
                          id="toast-duration"
                          type="number"
                          min="0"
                          max="10000"
                          step="500"
                          value={toastDuration}
                          onChange={(e) => setToastDuration(parseInt(e.target.value, 10) || 4000)}
                          onBlur={(e) => handleToastDurationChange(e.target.value)}
                          className="w-32"
                        />
                        <span className="text-sm text-muted-foreground">
                          {(toastDuration / 1000).toFixed(1)}s
                        </span>
                      </div>
                    </div>

                    {/* E2EE Settings */}
                    <div className="space-y-4 p-4 rounded-lg border-2 border-primary/20 bg-primary/5">
                      <div className="flex items-start gap-3">
                        <Shield className="h-5 w-5 text-primary mt-0.5" />
                        <div className="flex-1">
                          <h4 className="text-base font-semibold mb-1">End-to-End Encryption</h4>
                          <p className="text-sm text-muted-foreground mb-3">
                            Encrypt time entry descriptions locally with a 6-digit PIN. Your data stays private even on Toggl servers.
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between p-3 rounded-lg border bg-card">
                        <div className="space-y-0.5">
                          <Label htmlFor="e2ee-enabled" className="text-base font-medium">
                            Enable Encryption
                          </Label>
                          <p className="text-sm text-muted-foreground">
                            {encryption.isE2EEEnabled ?
                              (encryption.isUnlocked ? "Unlocked and active" : "Locked - unlock to view entries") :
                              "Protect your descriptions with encryption"}
                          </p>
                        </div>
                        <Switch
                          id="e2ee-enabled"
                          checked={encryption.isE2EEEnabled}
                          onCheckedChange={handleE2EEToggle}
                        />
                      </div>

                      {encryption.isE2EEEnabled && (
                        <div className="flex gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={handleChangePin}
                            className="flex-1"
                          >
                            Change PIN
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {activeSection === "api-keys" && (
                <div className="space-y-6">
                  <div>
                    <h3 className="text-xl font-semibold mb-1">API Keys</h3>
                    <p className="text-sm text-muted-foreground">
                      Manage your API credentials and integrations
                    </p>
                  </div>

                  {bbConnection.active && <div role="status" className="rounded-lg border p-3 text-sm space-y-2">
                    <p>{bbConnection.message}</p>
                    {bbConnection.status !== "connected" && <Button type="button" size="sm" variant="outline" disabled={bbConnection.status === "checking"} onClick={() => void bbConnection.reconnect(togglSessionToken)}>
                      {bbConnection.status === "checking" ? "Connecting…" : "Reconnect BB"}
                    </Button>}
                  </div>}
                  <div className="space-y-4 pt-4">
                    {/* Toggl Session Token */}
                    {showTogglKey && (
                      <div className="space-y-3 p-4 rounded-lg border bg-card">
                        <div>
                          <Label htmlFor="toggl-token" className="text-base font-medium">
                            Toggl Session Token
                          </Label>
                          <p className="text-xs text-muted-foreground mt-1">
                            Required for accessing Toggl Track data
                          </p>
                        </div>
                        <div className="relative">
                          <Input
                            id="toggl-token"
                            type={showTogglToken ? "text" : "password"}
                            value={togglSessionToken}
                            onChange={(e) => setTogglSessionToken(e.target.value)}
                            onBlur={(e) => handleApiKeyChange("toggl_session_token", e.target.value)}
                            placeholder="Enter your Toggl session token"
                            className="pr-10"
                          />
                          <button
                            type="button"
                            onClick={() => setShowTogglToken(!showTogglToken)}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                          >
                            {showTogglToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Task Automation Keys - Grouped */}
                    <div className="space-y-4 p-4 rounded-lg border-2 border-primary/20 bg-primary/5">
                      <div>
                        <h4 className="text-sm font-semibold mb-1 flex items-center gap-2">
                          <Shield className="h-4 w-4" />
                          Task Automation (Admin Only)
                        </h4>
                        <p className="text-xs text-muted-foreground">
                          Enter admin password to access API keys for task extraction and transcriptions
                        </p>
                      </div>

                      {/* Admin Password */}
                      <div className="space-y-3 p-3 rounded-lg border bg-card">
                        <div>
                          <Label htmlFor="admin-password" className="text-base font-medium">
                            Admin Password
                          </Label>
                          <p className="text-xs text-muted-foreground mt-1">
                            Required to view and edit automation API keys
                          </p>
                        </div>
                        <div className="relative">
                          <Input
                            id="admin-password"
                            type={showAdminPassword ? "text" : "password"}
                            value={adminPassword}
                            onChange={(e) => {
                              const value = e.target.value;
                              setAdminPassword(value);

                              // Hash the password and compare
                              if (value) {
                                (async () => {
                                  const encoder = new TextEncoder();
                                  const data = encoder.encode(value);
                                  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
                                  const hashArray = Array.from(new Uint8Array(hashBuffer));
                                  const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

                                  console.log('Password hash:', hashHex);
                                  const expectedHash = "a2ca63c171e9ef37a617b746e1fab6c1e90ba0089b92bccd7b7884a2e57fc68c";
                                  const isValid = hashHex === expectedHash;
                                  console.log('Is valid:', isValid);
                                  setIsAdminAuthenticated(isValid);

                                  if (isValid) {
                                    localStorage.setItem("admin_password", value);
                                  } else {
                                    localStorage.removeItem("admin_password");
                                  }
                                })();
                              } else {
                                setIsAdminAuthenticated(false);
                                localStorage.removeItem("admin_password");
                              }
                            }}
                            placeholder="Enter admin password"
                            className="pr-10"
                          />
                          <button
                            type="button"
                            onClick={() => setShowAdminPassword(!showAdminPassword)}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                          >
                            {showAdminPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>

                      {isAdminAuthenticated && (
                        <div className="space-y-4">
                          <div className="text-xs text-green-600 dark:text-green-400 flex items-center gap-1">
                            <Shield className="h-3 w-3" />
                            Admin authenticated - API keys visible
                          </div>

                      {/* Todoist API Key */}
                      <div className="space-y-3 p-3 rounded-lg border bg-card">
                        <div>
                          <Label htmlFor="todoist-key" className="text-base font-medium">
                            Todoist API Key
                          </Label>
                          <p className="text-xs text-muted-foreground mt-1">
                            Where extracted tasks will be created
                          </p>
                        </div>
                        <div className="relative">
                          <Input
                            id="todoist-key"
                            type={showTodoistKey ? "text" : "password"}
                            value={todoistApiKey}
                            onChange={(e) => setTodoistApiKey(e.target.value)}
                            onBlur={(e) => handleApiKeyChange("todoist_api_key", e.target.value)}
                            placeholder="Enter your Todoist API key"
                            className="pr-10"
                          />
                          <button
                            type="button"
                            onClick={() => setShowTodoistKey(!showTodoistKey)}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                          >
                            {showTodoistKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>

                      {/* Limitless API Key */}
                      {showLimitlessKey && (
                        <div className="space-y-3 p-3 rounded-lg border bg-card">
                          <div>
                            <Label htmlFor="limitless-key" className="text-base font-medium">
                              Limitless API Key
                            </Label>
                            <p className="text-xs text-muted-foreground mt-1">
                              Required for accessing Limitless transcriptions
                            </p>
                          </div>
                          <div className="relative">
                            <Input
                              id="limitless-key"
                              type={showLimitlessApiKey ? "text" : "password"}
                              value={limitlessApiKey}
                              onChange={(e) => setLimitlessApiKey(e.target.value)}
                              onBlur={(e) => handleApiKeyChange("limitless_api_key", e.target.value)}
                              placeholder="Enter your Limitless API key"
                              className="pr-10"
                            />
                            <button
                              type="button"
                              onClick={() => setShowLimitlessApiKey(!showLimitlessApiKey)}
                              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                            >
                              {showLimitlessApiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                            </button>
                          </div>
                        </div>
                      )}

                      {/* OpenAI API Key */}
                      <div className="space-y-3 p-3 rounded-lg border bg-card">
                        <div>
                          <Label htmlFor="openai-key" className="text-base font-medium">
                            OpenAI API Key
                          </Label>
                          <p className="text-xs text-muted-foreground mt-1">
                            Used to generate tasks from transcript context
                          </p>
                        </div>
                        <div className="relative">
                          <Input
                            id="openai-key"
                            type={showOpenaiKey ? "text" : "password"}
                            value={openaiApiKey}
                            onChange={(e) => setOpenaiApiKey(e.target.value)}
                            onBlur={(e) => handleApiKeyChange("openai_api_key", e.target.value)}
                            placeholder="sk-..."
                            className="pr-10"
                          />
                          <button
                            type="button"
                            onClick={() => setShowOpenaiKey(!showOpenaiKey)}
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                          >
                            {showOpenaiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                          </button>
                        </div>
                      </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {activeSection === "danger-zone" && (
                <div className="space-y-6">
                  <div>
                    <h3 className="text-xl font-semibold mb-1 text-destructive">Danger Zone</h3>
                    <p className="text-sm text-muted-foreground">
                      Irreversible actions that affect your account
                    </p>
                  </div>

                  <div className="space-y-4 pt-4">
                    <div className="p-6 rounded-lg border-2 border-destructive/50 bg-destructive/5">
                      <div className="flex items-start justify-between gap-4">
                        <div className="space-y-1">
                          <h4 className="font-semibold text-base">Reset All Credentials</h4>
                          <p className="text-sm text-muted-foreground">
                            Clear all stored API keys and session tokens. You will need to re-authenticate.
                          </p>
                        </div>
                        <Button
                          variant="destructive"
                          onClick={handleResetCredentials}
                          className="shrink-0"
                        >
                          Reset Credentials
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>

    {/* PIN Dialog */}
    <PinDialog
      open={pinDialogOpen}
      onOpenChange={setPinDialogOpen}
      mode={pinDialogMode}
      onSuccess={handlePinSuccess}
      error={pinError}
      lockoutTimeRemaining={encryption.isLockedOut() ? encryption.getLockoutTimeRemaining() : undefined}
    />
    </TooltipProvider>
  );
}
