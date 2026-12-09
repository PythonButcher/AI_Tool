import React from 'react';

/**
 * Modern duotone user silhouette with no outer circle or wireframe outline.
 */
export function AccountGlyph({ size = 16, className }) {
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
      <circle cx="12" cy="7.5" r="4.25" fill="currentColor" />
      <path
        d="M4.5 19.25C4.5 15.65 7.86 13.25 12 13.25C16.14 13.25 19.5 15.65 19.5 19.25C19.5 20.22 18.72 21 17.75 21H6.25C5.28 21 4.5 20.22 4.5 19.25Z"
        fill="currentColor"
        fillOpacity="0.72"
      />
    </svg>
  );
}

/**
 * Modern duotone cloud-and-arrow upload glyph with no square tray or wireframe outline.
 */
export function UploadGlyph({ size = 16, className }) {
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
        d="M17.6 19.5H6.8C4.15 19.5 2 17.4 2 14.8C2 12.48 3.72 10.55 5.96 10.17C6.64 6.94 9.5 4.5 12.92 4.5C16.72 4.5 19.83 7.49 20.02 11.24C21.2 11.88 22 13.13 22 14.57C22 17.29 20.03 19.5 17.6 19.5Z"
        fill="currentColor"
        fillOpacity="0.34"
      />
      <path
        d="M12.78 9.22C12.35 8.79 11.65 8.79 11.22 9.22L7.72 12.72C7.29 13.15 7.29 13.85 7.72 14.28C8.15 14.71 8.85 14.71 9.28 14.28L10.9 12.66V18.4C10.9 19.01 11.39 19.5 12 19.5C12.61 19.5 13.1 19.01 13.1 18.4V12.66L14.72 14.28C15.15 14.71 15.85 14.71 16.28 14.28C16.71 13.85 16.71 13.15 16.28 12.72L12.78 9.22Z"
        fill="currentColor"
      />
    </svg>
  );
}
