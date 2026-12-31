import type { ReactElement } from 'react';

export interface HouseLogoProps {
  size?: number;
  className?: string;
}

/**
 * Geometric house + ledger badge mark for C-20-24.
 * Matches `public/favicon.svg` so the tab icon and header mark stay consistent.
 */
export function HouseLogo({ size = 24, className = '' }: HouseLogoProps): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`.trim()}
    >
      <rect width="32" height="32" rx="7" fill="#1F6F5C" />
      <path
        d="M8 15.2L16 8.5L24 15.2V23.2C24 23.75 23.55 24.2 23 24.2H9C8.45 24.2 8 23.75 8 23.2V15.2Z"
        stroke="#FFFFFF"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <rect x="12.2" y="16" width="7.6" height="1.8" rx="0.9" fill="#FFFFFF" />
      <rect x="12.2" y="19.3" width="4.8" height="1.8" rx="0.9" fill="#FFFFFF" fillOpacity="0.72" />
    </svg>
  );
}
