/** Símbolo do Lead3T: marca o conector no menu e no topo das telas dele. */
export function Lead3tLogo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <rect width="48" height="48" rx="11" fill="#1F3DFF" />
      <path
        d="M16 36.5V12M9.5 18.5L16 11.5l6.5 7"
        stroke="#fff"
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M16 36.5h12" stroke="#fff" strokeWidth="4.5" strokeLinecap="round" />
      <circle cx="35" cy="36.5" r="3.6" fill="#F3B8C5" />
    </svg>
  );
}
