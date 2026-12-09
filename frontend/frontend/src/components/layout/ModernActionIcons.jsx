import React from 'react';

/**
 * Restrained geometric user glyph matching Datastream's mineral-ink UI.
 * No outer circle or boxy outline.
 */
export function AccountGlyph({ size = 15, className }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      style={{ flexShrink: 0 }}
    >
      <circle cx="12" cy="8" r="3.6" fill="currentColor" />
      <path
        d="M5.25 19.25C5.25 15.95 8.2 13.75 12 13.75C15.8 13.75 18.75 15.95 18.75 19.25"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Minimal architectural upload glyph: clean upward arrow above a single baseline.
 * No square tray, no puffy cloud, no heavy wireframe box.
 */
export function UploadGlyph({ size = 15, className }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
      style={{ flexShrink: 0 }}
    >
      <path
        d="M12 15.5V4.5M12 4.5L7.5 9M12 4.5L16.5 9M5.5 19.5H18.5"
        stroke="currentColor"
        strokeWidth="1.95"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
