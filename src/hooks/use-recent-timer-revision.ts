"use client";
import { useEffect, useState } from "react";
export function useRecentTimerRevision() {
  const [revision,setRevision] = useState(0);
  useEffect(() => {
    const changed = () => setRevision(n => n+1);
    window.addEventListener("deeplog-recents-updated",changed);
    return () => window.removeEventListener("deeplog-recents-updated",changed);
  },[]);
  return revision;
}
