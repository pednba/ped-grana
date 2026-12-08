import { Logo, Wordmark } from '@/components/Logo';
import { LANGS, setLang, suggestedLang } from '@/lib/i18n';
import { cn } from '@/lib/cn';

/** Primeira abertura neste aparelho: escolha do idioma (o texto aparece nos dois idiomas). */
export function LanguageChoice() {
  const suggested = suggestedLang();
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col items-center justify-center gap-6 p-6">
      <div className="flex flex-col items-center gap-3">
        <Logo size={56} />
        <Wordmark />
      </div>
      <h1 className="text-center text-lg font-semibold">
        Escolha o idioma
        <span className="block text-sm font-normal text-muted">Choose your language</span>
      </h1>
      <div className="flex w-full flex-col gap-2">
        {LANGS.map((l) => (
          <button
            key={l.id}
            type="button"
            onClick={() => setLang(l.id)}
            className={cn(
              'min-h-12 rounded-lg border px-4 text-base font-semibold',
              l.id === suggested ? 'border-brand bg-brand text-white' : 'border-line',
            )}
          >
            {l.label}
          </button>
        ))}
      </div>
      <p className="text-center text-xs text-muted">
        Dá para trocar depois em Mais › Idioma.
        <span className="block">You can change it later in More › Language.</span>
      </p>
    </main>
  );
}
