import { useId } from 'react';

/**
 * Logo.jsx — CivicFix flagship brand logo component.
 *
 * Emblem: "Civic Shield-Pin" — an open geometric "C" sculpted into a protective
 * location shield-pin, crossed by a two-facet warm-amber resolution checkmark
 * breaking dynamically through the upper-right portal.
 *
 * Props:
 *   variant   "full" | "mark"   — full = mark + wordmark, mark = icon only
 *   size      number            — controls height in px (width scales proportionally)
 *   className string            — additional CSS classes
 *   reversed  boolean           — white + amber palette for dark surfaces
 *   mono      boolean           — single-colour currentColor (inherits CSS color)
 */

// Sculpted C-Shield-Pin outer contour (48×48 viewBox, optically centered)
const PIN_PATH =
  'M 39.36 25.05 ' +
  'C 38.45 30.80, 33.40 36.85, 25.25 43.15 ' +
  'Q 23.50 44.50, 21.75 43.15 ' +
  'C 12.10 35.70, 7.00 28.80, 7.00 20.50 ' +
  'A 16.5 16.5 0 0 1 29.68 5.20 ' +
  'A 3.5 3.5 0 0 1 27.06 11.69 ' +
  'A 9.5 9.5 0 1 0 32.63 23.12 ' +
  'A 3.5 3.5 0 0 1 39.36 25.05 Z';

// Two-part folded precision Fix-Checkmark (downstroke + luminous upstroke)
const CHECK_SHORT = 'M 18.2 20.5 L 22.6 24.9';
const CHECK_LONG  = 'M 22.6 24.9 L 39.2 8.3';
const CHECK_FULL  = 'M 18.2 20.5 L 22.6 24.9 L 39.2 8.3';

export default function Logo({
  variant   = 'full',
  size      = 32,
  className = '',
  reversed  = false,
  mono      = false,
}) {
  // Unique gradient IDs per instance — prevents collisions when multiple <Logo />
  // instances exist in the DOM (e.g. desktop sidebar + hidden mobile drawer).
  const uid = useId().replace(/:/g, '');
  const tealGradId  = `cf-teal-${uid}`;
  const shortGradId = `cf-short-${uid}`;
  const longGradId  = `cf-long-${uid}`;

  // ── Wordmark colours ───────────────────────────────────────────────────────
  const wordCivic = mono ? 'currentColor' : reversed ? '#ffffff' : '#0B4F6C';
  const wordFix   = mono ? 'currentColor' : reversed ? '#F59E0B' : '#D97706';

  // ── Mark element (48×48 viewBox) ───────────────────────────────────────────
  const Mark = (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
      style={{ height: size, width: size, flexShrink: 0, display: 'block' }}
    >
      {!mono && (
        <defs>
          {!reversed && (
            <linearGradient id={tealGradId} x1="0.15" y1="0" x2="0.85" y2="1">
              <stop offset="0%"   stopColor="#137199" />
              <stop offset="52%"  stopColor="#0B4F6C" />
              <stop offset="100%" stopColor="#063449" />
            </linearGradient>
          )}
          <linearGradient id={shortGradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%"   stopColor={reversed ? '#E5850B' : '#D97706'} />
            <stop offset="100%" stopColor={reversed ? '#C26A07' : '#B45309'} />
          </linearGradient>
          <linearGradient id={longGradId} x1="0" y1="1" x2="1" y2="0">
            <stop offset="0%"   stopColor="#E5850B" />
            <stop offset="50%"  stopColor="#F59E0B" />
            <stop offset="100%" stopColor="#FCD34D" />
          </linearGradient>
        </defs>
      )}

      {/* Sculpted Open-C Civic Shield-Pin */}
      <path
        d={PIN_PATH}
        fill={mono ? 'currentColor' : reversed ? '#ffffff' : `url(#${tealGradId})`}
      />

      {/* Precision Resolution Checkmark breaking cleanly through the C-portal */}
      {mono ? (
        <path
          d={CHECK_FULL}
          stroke="currentColor"
          strokeWidth="4.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <>
          <path
            d={CHECK_SHORT}
            stroke={`url(#${shortGradId})`}
            strokeWidth="4.6"
            strokeLinecap="round"
          />
          <path
            d={CHECK_LONG}
            stroke={`url(#${longGradId})`}
            strokeWidth="4.6"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );

  if (variant === 'mark') {
    return (
      <span
        className={className}
        role="img"
        aria-label="CivicFix"
        style={{ display: 'inline-flex', alignItems: 'center' }}
      >
        {Mark}
      </span>
    );
  }

  // ── Full variant: mark + refined wordmark ──────────────────────────────────
  const fontSize  = Math.round(size * 0.62);
  const letterGap = Math.round(size * 0.22);

  return (
    <span
      className={className}
      role="img"
      aria-label="CivicFix"
      style={{
        display:    'inline-flex',
        alignItems: 'center',
        gap:        letterGap,
        lineHeight: 1,
      }}
    >
      {Mark}
      <span
        aria-hidden="true"
        style={{
          fontFamily:    "'DM Sans', 'Inter', system-ui, sans-serif",
          fontWeight:    800,
          fontSize:      fontSize,
          letterSpacing: '-0.03em',
          lineHeight:    1,
          whiteSpace:    'nowrap',
        }}
      >
        <span style={{ color: wordCivic }}>Civic</span>
        <span style={{ color: wordFix }}>Fix</span>
      </span>
    </span>
  );
}
