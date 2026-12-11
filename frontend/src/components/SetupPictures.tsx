/**
 * Simple drawings for the setup wizard (decision 5A): Zoiko Pay's own
 * colours, no screenshots and nothing taken from another company. The
 * colours come from CSS classes (components.css, ".zp-pic-*").
 */

/** Guided dashboard setup: a dashboard window with a checklist. */
export function GuidedPicture() {
  return (
    <svg className="zp-pic" viewBox="0 0 240 130" aria-hidden="true" focusable="false">
      <rect className="zp-pic-bg" x="0" y="0" width="240" height="130" rx="10" />
      <rect className="zp-pic-window" x="22" y="16" width="196" height="104" rx="8" />
      <rect className="zp-pic-nav" x="22" y="16" width="44" height="104" rx="8" />
      <rect className="zp-pic-nav" x="50" y="16" width="16" height="104" />
      {[34, 46, 58, 70].map((y) => <rect key={y} className="zp-pic-nav-line" x="30" y={y} width="26" height="4" rx="2" />)}
      {[0, 1, 2].map((i) => (
        <g key={i} transform={`translate(80 ${32 + i * 26})`}>
          <circle className={i < 2 ? "zp-pic-brand" : "zp-pic-line"} cx="8" cy="8" r="8" />
          {i < 2 && <path className="zp-pic-tick" d="M4 8.5 7 11.5 12.5 5.5" />}
          <rect className="zp-pic-line" x="24" y="3" width={i === 1 ? 84 : 104} height="5" rx="2.5" />
          <rect className="zp-pic-soft" x="24" y="11" width="60" height="4" rx="2" />
        </g>
      ))}
    </svg>
  );
}

/** Developer / API setup: a code window with a TEST key. */
export function DeveloperPicture() {
  return (
    <svg className="zp-pic" viewBox="0 0 240 130" aria-hidden="true" focusable="false">
      <rect className="zp-pic-bg" x="0" y="0" width="240" height="130" rx="10" />
      <rect className="zp-pic-code" x="22" y="16" width="196" height="104" rx="8" />
      {[0, 1, 2].map((i) => <circle key={i} className="zp-pic-dot" cx={36 + i * 12} cy="30" r="4" />)}
      <text className="zp-pic-mono" x="34" y="58">{"{ }"}</text>
      <rect className="zp-pic-brand" x="64" y="50" width="70" height="6" rx="3" />
      <rect className="zp-pic-code-line" x="64" y="64" width="110" height="6" rx="3" />
      <rect className="zp-pic-code-line" x="64" y="78" width="88" height="6" rx="3" />
      <rect className="zp-pic-accent" x="64" y="92" width="52" height="6" rx="3" />
      <rect className="zp-pic-code-line" x="122" y="92" width="60" height="6" rx="3" />
    </svg>
  );
}

/** "Get started in your sandbox": a small drawing of the TEST dashboard. */
export function DashboardPreview() {
  return (
    <svg className="zp-pic zp-pic-preview" viewBox="0 0 360 250" role="img" aria-label="Preview of your TEST dashboard" focusable="false">
      <rect className="zp-pic-bg" x="0" y="0" width="360" height="250" rx="12" />
      <rect className="zp-pic-window" x="16" y="16" width="328" height="218" rx="10" />
      <rect className="zp-pic-nav" x="16" y="16" width="70" height="218" rx="10" />
      <rect className="zp-pic-nav" x="70" y="16" width="16" height="218" />
      <rect className="zp-pic-accent" x="28" y="30" width="34" height="8" rx="4" />
      {[54, 68, 82, 96, 110].map((y) => <rect key={y} className="zp-pic-nav-line" x="28" y={y} width="44" height="5" rx="2.5" />)}
      <rect className="zp-pic-strip" x="86" y="16" width="258" height="14" />
      <text className="zp-pic-strip-text" x="96" y="26">TEST</text>
      {[0, 1, 2].map((i) => (
        <g key={i} transform={`translate(${100 + i * 80} 44)`}>
          <rect className="zp-pic-card" width="70" height="44" rx="6" />
          <rect className="zp-pic-soft" x="8" y="9" width="34" height="4" rx="2" />
          <rect className="zp-pic-line" x="8" y="20" width="48" height="8" rx="3" />
          <rect className={i === 1 ? "zp-pic-red" : "zp-pic-brand"} x="8" y="33" width="20" height="4" rx="2" />
        </g>
      ))}
      <rect className="zp-pic-card" x="100" y="100" width="230" height="120" rx="6" />
      <rect className="zp-pic-soft" x="112" y="112" width="60" height="5" rx="2.5" />
      <path className="zp-pic-area" d="M112 200 L140 182 L168 188 L196 164 L224 170 L252 146 L280 152 L318 126 L318 208 L112 208 Z" />
      <path className="zp-pic-chart" d="M112 200 L140 182 L168 188 L196 164 L224 170 L252 146 L280 152 L318 126" />
    </svg>
  );
}
