/**
 * TalentLens brand mark.
 *
 * The glyph is a two-lens / dual-intelligence motif.
 * Supports `onAccent` for placement on accent-coloured backgrounds
 * (auth panels, CtaBand) where both glyph and wordmark must be white.
 */
export interface BrandMarkProps {
  /** When true, hides the wordmark — used in collapsed sidebar. */
  compact?: boolean;
  size?: 'sm' | 'md' | 'lg';
  /** Renders white glyph + white wordmark for accent/dark backgrounds. */
  onAccent?: boolean;
}

export function BrandMark({ compact = false, size = 'md', onAccent = false }: BrandMarkProps) {
  const glyphSize = size === 'lg' ? 32 : size === 'sm' ? 24 : 28;

  const wordmarkClass = [
    'font-semibold',
    size === 'lg'
      ? 'text-[17px] tracking-[-0.02em]'
      : size === 'sm'
        ? 'text-[12px] tracking-[-0.01em]'
        : 'text-[14px] tracking-[-0.015em]',
    onAccent ? 'text-white' : 'text-foreground',
  ].join(' ');

  return (
    <div className="flex items-center gap-2">
      <svg
        width={glyphSize}
        height={glyphSize}
        viewBox="0 0 28 28"
        fill="none"
        aria-hidden="true"
        className="shrink-0"
      >
        {onAccent ? (
          /* On accent background: white lenses */
          <>
            <circle cx="10.5" cy="14" r="7.5" fill="white" fillOpacity="0.90" />
            <circle cx="17.5" cy="14" r="7.5" fill="white" fillOpacity="0.45" />
            <path
              d="M14 7.5 C16.2 9.5 16.2 18.5 14 20.5 C11.8 18.5 11.8 9.5 14 7.5Z"
              fill="white"
              fillOpacity="0.65"
            />
          </>
        ) : (
          /* Default: accent-coloured lenses */
          <>
            <circle cx="10.5" cy="14" r="7.5" fill="var(--accent)" />
            <circle cx="17.5" cy="14" r="7.5" fill="var(--accent)" fillOpacity="0.38" />
            <path
              d="M14 7.5 C16.2 9.5 16.2 18.5 14 20.5 C11.8 18.5 11.8 9.5 14 7.5Z"
              fill="white"
              fillOpacity="0.55"
            />
          </>
        )}
      </svg>

      {!compact && (
        <span className={wordmarkClass}>TalentLens</span>
      )}
    </div>
  );
}
