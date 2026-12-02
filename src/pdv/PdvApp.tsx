/**
 * PdvApp — /admin/pdv. Mesmo login do Admin (Supabase Auth + perfil ativo).
 * Administrador e Operador entram; o resto do Admin é só do administrador.
 * Carrega SÓ o necessário: perfil, caixa aberto e o catálogo (já em cache).
 * Não busca pedidos nem abre assinaturas Realtime de pedidos.
 */
import { useEffect, useState } from "react";

import { LoginPage } from "@/admin/LoginPage";
import { isSupabaseConfigured } from "@/lib/supabase";
import { getStaffAccess, onAuthChange, signOutAdmin, type StaffAccess } from "@/lib/auth";
import { OpenCashScreen } from "./CashViews";
import { PdvScreen } from "./PdvScreen";
import { getOpenSession, type CashSummary } from "./pdv-db";
import { Btn, Toasts } from "./ui";

export default function PdvApp() {
  const [access, setAccess] = useState<StaffAccess | null>(null);
  const [session, setSession] = useState<CashSummary | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = "PDV · Avilez Burguer";
    if (!isSupabaseConfigured) return;
    let alive = true;
    const check = () => void getStaffAccess().then((a) => alive && setAccess(a));
    check();
    const unsub = onAuthChange(check);
    return () => {
      alive = false;
      unsub();
    };
  }, []);

  async function loadSession() {
    setError(null);
    try {
      setSession(await getOpenSession());
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    if (access?.authed) void loadSession();
  }, [access?.authed]);

  if (!isSupabaseConfigured) {
    return <Center>O PDV precisa do Supabase configurado (as vendas são gravadas no banco).</Center>;
  }
  if (!access) return <Center>Carregando…</Center>;
  if (!access.authed) return <LoginPage onEnter={() => { /* onAuthChange libera */ }} />;

  async function logout() {
    await signOutAdmin();
    window.location.replace("/admin/pdv");
  }

  if (error && session === undefined) {
    return (
      <Center>
        <p className="mb-3">Não foi possível carregar o caixa: {error}</p>
        <Btn variant="primary" onClick={() => void loadSession()}>Tentar de novo</Btn>
      </Center>
    );
  }
  if (session === undefined) return <Center>Carregando caixa…</Center>;

  return (
    <>
      <Toasts />
      {session === null ? (
        <OpenCashScreen
          name={access.name}
          isAdmin={access.isAdmin}
          onOpened={setSession}
          onExit={() => (access.isAdmin ? window.location.assign("/admin") : void logout())}
        />
      ) : (
        <PdvScreen
          name={access.name}
          isAdmin={access.isAdmin}
          session={session}
          onSession={setSession}
          onClosed={() => setSession(null)}
          onLogout={() => void logout()}
        />
      )}
    </>
  );
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh flex-col items-center justify-center bg-background p-6 text-center text-muted-foreground">{children}</div>;
}
