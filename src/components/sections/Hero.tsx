import { Container } from "@/components/ui";
import burgerPhoto from "@/assets/burger.webp";
import { useSettings, useMenuSections } from "@/hooks";
import { cn } from "@/lib/utils";
import { useClubInfo } from "@/hooks/use-club";
import { BurgerGlyph } from "@/components/club/ClubStamps";

/**
 * Hero — primeira tela do site (campo amarelo #FDBE0A + tudo em preto).
 * Estilo campanha, mobile first: título gigante + 1 ação + foto.
 * "Ver Cardápio" rola suave até a PRIMEIRA categoria visível do cardápio.
 */
export function Hero() {
  const { landing, storeOpen } = useSettings();
  const sections = useMenuSections();
  const { info: club } = useClubInfo();
  const goToMenu = () => {
    // primeira categoria visível (dinâmica); fallback para "inicio" se não houver
    const firstId = sections[0]?.category.id;
    const el = firstId ? document.getElementById(firstId) : null;
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <section
      id="inicio"
      aria-labelledby="hero-title"
      className={cn(
        "relative flex min-h-dvh flex-col overflow-hidden bg-[#fdbe0a] text-brand-ink",
        storeOpen ? (club ? "pt-24 md:pt-28" : "pt-16 md:pt-20") : "pt-6"
      )}
    >
      <Container className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-2 lg:items-center lg:gap-8">
        {/* Texto + ação */}
        <div className="lg:self-center">
          <h1
            id="hero-title"
            className="mt-8 max-w-[11ch] font-condensed uppercase leading-[0.88] tracking-[0.005em] text-brand-ink lg:mt-0 lg:max-w-[9ch] [transform:skewX(-4deg)] [transform-origin:left]"
            style={{ fontSize: "clamp(3.75rem, 17vw, 8.5rem)" }}
          >
            {landing.heroTitle}
          </h1>

          <div className={cn("mt-8", club && "grid grid-cols-2 gap-2.5 sm:flex sm:flex-wrap")}>
            <button
              type="button"
              onClick={goToMenu}
              className={cn("inline-flex h-14 items-center justify-center gap-2 rounded-lg bg-brand-ink text-[0.95rem] font-bold uppercase tracking-wide text-[#fdbe0a] transition-colors duration-hover ease-brand hover:bg-black active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-ink focus-visible:ring-offset-2 focus-visible:ring-offset-[#fdbe0a]", club ? "px-4 sm:px-9" : "px-9")}
            >
              Ver Cardápio
            </button>
            {club && (
              <a
                href="/clube"
                className="inline-flex h-14 items-center justify-center gap-2 rounded-lg border-2 border-brand-ink px-3 text-[0.85rem] font-bold uppercase tracking-wide text-brand-ink sm:text-[0.95rem] transition-colors duration-hover ease-brand hover:bg-brand-ink hover:text-[#fdbe0a] active:scale-[0.98] sm:px-7"
              >
                <BurgerGlyph className="size-5 shrink-0" /> <span className="leading-tight">Minha Fidelidade</span>
              </a>
            )}
          </div>
        </div>

        {/* Foto do hambúrguer — protagonista na base (mobile) / direita (desktop) */}
        <div className="mt-auto w-full lg:mt-0 lg:flex lg:h-full lg:items-end lg:self-stretch">
          <img
            src={burgerPhoto}
            alt="Hambúrguer Avilez"
            width={941}
            height={822}
            className="-mx-5 block h-auto w-[calc(100%+2.5rem)] max-w-none lg:mx-0 lg:w-full lg:origin-bottom-right lg:scale-[1.15]"
          />
        </div>
      </Container>
    </section>
  );
}
