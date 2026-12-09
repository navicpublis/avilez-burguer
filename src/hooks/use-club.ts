import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { clientUsesBackend } from "@/lib/supabase";
import {
  getClubToken, setClubToken, getPendingReward, subscribeClubLocal, isClubError,
  type ClubPortal, type ClubProgramInfo, type PendingReward,
} from "@/services/club";
import { fetchClubInfo, fetchClubPortal } from "@/services/club-db";

/* ── informações públicas do programa (1 chamada por visita) ── */
let infoCache: ClubProgramInfo | null | undefined;
let infoPromise: Promise<ClubProgramInfo | null> | null = null;

function loadInfo(): Promise<ClubProgramInfo | null> {
  if (infoCache !== undefined) return Promise.resolve(infoCache);
  if (!infoPromise) {
    infoPromise = fetchClubInfo().then((v) => { infoCache = v; return v; });
  }
  return infoPromise;
}

/**
 * Programa ativo? Enquanto o admin não ativar (ou sem banco / modo emergência),
 * NADA do Clube aparece no site.
 */
export function useClubInfo(): { info: ClubProgramInfo | null; ready: boolean } {
  const [info, setInfo] = useState<ClubProgramInfo | null | undefined>(infoCache);
  useEffect(() => {
    if (!clientUsesBackend) { setInfo(null); return; }
    let alive = true;
    loadInfo().then((v) => { if (alive) setInfo(v); });
    return () => { alive = false; };
  }, []);
  return { info: info && info.active ? info : null, ready: info !== undefined || !clientUsesBackend };
}

/* ── estado local (token / recompensa escolhida) ── */
export function useClubToken(): string | null {
  return useSyncExternalStore(subscribeClubLocal, getClubToken, () => null);
}

export function usePendingReward(): PendingReward | null {
  const raw = useSyncExternalStore(
    subscribeClubLocal,
    () => { try { return localStorage.getItem("avilez_club_reward"); } catch { return null; } },
    () => null,
  );
  // re-parse só quando o texto mudar
  return raw ? getPendingReward() : null;
}

/* ── "Meu Clube" do cliente identificado neste aparelho ── */
// cache curto (60s) compartilhado: carrinho, checkout e página não repetem a consulta
let portalCache: { token: string; data: ClubPortal; at: number } | null = null;
const PORTAL_TTL = 60_000;

export function invalidateClubPortal(): void { portalCache = null; }

export function useClubPortal(): {
  token: string | null;
  portal: ClubPortal | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
} {
  const token = useClubToken();
  const cached = portalCache && portalCache.token === token ? portalCache.data : null;
  const [portal, setPortal] = useState<ClubPortal | null>(cached);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => { portalCache = null; setTick((t) => t + 1); }, []);

  useEffect(() => {
    if (!token || !clientUsesBackend) { setPortal(null); setError(null); return; }
    if (portalCache && portalCache.token === token && Date.now() - portalCache.at < PORTAL_TTL) {
      setPortal(portalCache.data);
      return;
    }
    let alive = true;
    setLoading(true);
    fetchClubPortal(token)
      .then((p) => {
        portalCache = { token, data: p, at: Date.now() };
        if (alive) { setPortal(p); setError(null); }
      })
      .catch((e) => {
        if (!alive) return;
        // token que não existe mais: sai do clube neste aparelho
        if (isClubError(e) && /TOKEN_INVALIDO/.test(String(e?.message))) setClubToken(null);
        setError(String(e?.message ?? e));
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [token, tick]);

  return { token, portal: token ? portal : null, loading, error, reload };
}
