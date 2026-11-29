import Image from 'next/image';

/**
 * TalentLens brand mark: the round "T" glyph plus a two-tone wordmark
 * ("Talent" + "Lens"). Assets live in `public/brand/` (`mark.png`, and a white
 * silhouette `mark-white.png` for accent/dark panels).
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
  const glyphSize = size === 'lg' ? 36 : size === 'sm' ? 26 : 30;

  const wordmarkClass = [
    'font-semibold',
    size === 'lg'
      ? 'text-[18px] tracking-[-0.02em]'
      : size === 'sm'
        ? 'text-[13px] tracking-[-0.01em]'
        : 'text-[15px] tracking-[-0.015em]',
    onAccent ? 'text-white' : 'text-foreground',
  ].join(' ');

  return (
    <div className="flex items-center gap-2">
      <Image
        src={onAccent ? '/brand/mark-white.png' : '/brand/mark.png'}
        alt=""
        width={glyphSize}
        height={glyphSize}
        aria-hidden="true"
        className="shrink-0"
        loading="eager"
      />

      {!compact && (
        <span className={wordmarkClass}>
          Talent<span className={onAccent ? undefined : 'text-accent'}>Lens</span>
        </span>
      )}
    </div>
  );
}
