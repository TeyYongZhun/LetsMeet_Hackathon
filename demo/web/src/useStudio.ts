import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientActionBody, ServerMessage, StudioSnapshot } from "../../../src/platform/web/protocol";

export type Act = (action: ClientActionBody) => Promise<boolean>;

/** Live connection to the Studio server: latest snapshot, a ticking clock, and acked actions. */
export function useStudio() {
  const [state, setState] = useState<StudioSnapshot | null>(null);
  const [now, setNow] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const stateRef = useRef<StudioSnapshot | null>(null);
  const pending = useRef(new Map<number, (ok: boolean) => void>());
  const seq = useRef(0);

  useEffect(() => {
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const connect = () => {
      const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
      wsRef.current = ws;
      ws.onopen = () => setConnected(true);
      ws.onclose = () => {
        setConnected(false);
        for (const done of pending.current.values()) done(false);
        pending.current.clear();
        if (!closed) retry = setTimeout(connect, 1000);
      };
      ws.onmessage = (e) => {
        const msg = JSON.parse(String(e.data)) as ServerMessage;
        if (msg.t === "snapshot") {
          stateRef.current = msg.state;
          setState(msg.state);
          setNow(msg.state.now);
        } else if (msg.t === "clock") setNow(msg.now);
        else if (msg.t === "busy") setBusy(msg.value);
        else if (msg.t === "done") {
          pending.current.get(msg.id)?.(msg.ok);
          pending.current.delete(msg.id);
        }
      };
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(retry);
      wsRef.current?.close();
    };
  }, []);

  const act = useCallback<Act>((action) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve(false);
    const id = ++seq.current;
    return new Promise<boolean>((resolve) => {
      pending.current.set(id, resolve);
      ws.send(JSON.stringify({ ...action, id }));
    });
  }, []);

  return { state, stateRef, now: now ?? state?.now ?? null, busy, connected, act };
}
