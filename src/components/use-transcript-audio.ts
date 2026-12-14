"use client";

import * as React from "react";
import { toast } from "@/lib/toast";

type Active = { key: string; loading: boolean } | null;
type AudioPart = { blob: Blob; nextOffsetMs: number };
type PendingPart = { key: string; request: AbortController; promise: Promise<AudioPart> };
export function useTranscriptAudio() {
  const [active, setActive] = React.useState<Active>(null);
  const saved = React.useRef(new Map<string, { part: AudioPart; at: number }>());
  const hover = React.useRef<PendingPart | null>(null);
  const partKey = (id: string, offsetMs: number) => id + ":" + offsetMs;
  const requestPart = React.useCallback((id: string, offsetMs: number): PendingPart => {
    const key = partKey(id, offsetMs), request = new AbortController();
    const promise = (async () => {
      const response = await fetch("/api/archive/lifelogs/" + encodeURIComponent(id) + "/audio?offsetMs=" + offsetMs, { signal: request.signal });
      if (!response.ok) throw new Error("Audio unavailable");
      const header = response.headers.get("X-Audio-Next-Offset-Ms");
      const nextOffsetMs = header == null ? NaN : Number(header);
      if (!Number.isFinite(nextOffsetMs) || nextOffsetMs <= offsetMs) throw new Error("Invalid audio continuation");
      const blob = await response.blob();
      if (request.signal.aborted) throw new Error("Canceled");
      const part = { blob, nextOffsetMs };
      if (saved.current.size >= 4) saved.current.delete(saved.current.keys().next().value!);
      saved.current.set(key, { part, at: Date.now() });
      return part;
    })();
    return { key, request, promise };
  }, []);
  const current = React.useRef<{ key: string; audio?: HTMLAudioElement; url?: string; request: AbortController } | null>(null);
  const stop = React.useCallback(() => {
    const previous = current.current;
    current.current = null;
    previous?.request.abort();
    previous?.audio?.pause();
    if (previous?.url) URL.revokeObjectURL(previous.url);
    setActive(null);
  }, []);
  React.useEffect(() => () => { stop(); hover.current?.request.abort(); saved.current.clear(); }, [stop]);

  const cancelPreload = React.useCallback(() => {
    if (hover.current && hover.current.request !== current.current?.request) {
      hover.current.request.abort();
      hover.current = null;
    }
  }, []);
  const preload = React.useCallback((id: string, start: number) => {
    const offsetMs = Math.max(0, start), key = partKey(id, offsetMs);
    const existing = saved.current.get(key);
    if (existing && Date.now() - existing.at < 120_000) return;
    if (hover.current?.key === key && !hover.current.request.signal.aborted) return;
    cancelPreload();
    const pending = requestPart(id, offsetMs);
    hover.current = pending;
    // Speculation never plays sound or produces an error toast. Click can retry a failed preload.
    void pending.promise.catch(() => { if (hover.current === pending) hover.current = null; });
  }, [cancelPreload, requestPart]);

  const play = React.useCallback(async (id: string, ordinal: number, start: number, end?: number) => {
    const key = id + ":" + ordinal;
    const wasActive = current.current?.key === key;
    stop();
    if (wasActive) return;
    const state: NonNullable<typeof current.current> = { key, request: new AbortController() };
    current.current = state;
    setActive({ key, loading: true });
    const fail = () => {
      if (current.current === state) { stop(); toast.error("Saved audio is unavailable. Please try again."); }
    };
    const loadPart = async (offsetMs: number): Promise<void> => {
      if (current.current !== state) return;
      setActive({ key, loading: true });
      try {
        const cacheKey = partKey(id, offsetMs), cached = saved.current.get(cacheKey);
        let part: AudioPart;
        if (cached && Date.now() - cached.at < 120_000) part = cached.part;
        else {
          const pending = hover.current?.key === cacheKey && !hover.current.request.signal.aborted
            ? hover.current : requestPart(id, offsetMs);
          state.request = pending.request;
          part = await pending.promise;
        }
        const { blob, nextOffsetMs } = part;
        if (current.current !== state) return;
        state.audio?.pause();
        if (state.url) URL.revokeObjectURL(state.url);
        state.url = URL.createObjectURL(blob);
        const audio = new Audio(state.url);
        state.audio = audio;
        audio.onloadedmetadata = () => {
          if (current.current !== state) return;
          void audio.play().then(() => {
            if (current.current === state) setActive({ key, loading: false });
          }).catch(fail);
        };
        audio.ontimeupdate = () => {
          if (current.current === state && end != null && end > start && offsetMs + audio.currentTime * 1000 >= end) stop();
        };
        audio.onended = () => {
          if (current.current !== state) return;
          // Only a line that continues past this file requests another upload, after playback reaches its boundary.
          if (end != null && end > nextOffsetMs) void loadPart(nextOffsetMs);
          else stop();
        };
        audio.onerror = fail;
        audio.load();
      } catch { fail(); }
    };
    await loadPart(Math.max(0, start));
  }, [requestPart, stop]);
  return { active, play, stop, preload, cancelPreload };
}
