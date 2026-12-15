/** Símbolo aprovado "Moeda G" (docs/brand/logo.svg). */
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="9" fill="#0F5D4B" />
      <circle cx="16" cy="16" r="10.5" fill="#F2B441" />
      <path
        d="M21.4 11.6A7 7 0 1 0 23 16.6H16.5"
        fill="none"
        stroke="#0F5D4B"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="font-display text-lg">
      <span className="font-extrabold">PED</span> <span className="font-bold text-brand">Grana</span>
    </span>
  );
}
