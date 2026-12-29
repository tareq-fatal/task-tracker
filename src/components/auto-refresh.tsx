"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { pollAllowed } from "@/lib/poll-idle";

/** Poor-man's realtime: re-fetch the server component on an interval while
 *  someone is looking (see poll-idle.ts). (No WebSocket layer in this stack —
 *  deliberate.) */
export function AutoRefresh({ seconds = 30 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    pollAllowed(); // ab jetzt Eingaben merken
    const id = setInterval(() => {
      if (pollAllowed()) router.refresh();
    }, seconds * 1000);
    return () => clearInterval(id);
  }, [router, seconds]);
  return null;
}
