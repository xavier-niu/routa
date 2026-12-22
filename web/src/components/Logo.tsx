// A router: two antennas, and a body with two lights and a port, in front of a
// tilted signal that fades towards it. Black on light pages, white on dark ones. logo.svg is the same mark for the browser tab.
export const Logo = ({ size = 28 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden>
    <rect width="32" height="32" rx="7.5" fill="currentColor" />
    <g stroke="var(--paper)" strokeWidth="2.4" strokeLinecap="round" transform="rotate(30 16 19)">
      <path strokeOpacity=".75" d="M6.1 9.1a14 14 0 0 1 19.8 0" />
      <path strokeOpacity=".45" d="M8.93 11.93a10 10 0 0 1 14.14 0" />
      <path strokeOpacity=".22" d="M11.76 14.76a6 6 0 0 1 8.48 0" />
    </g>
    <rect x="5" y="16.5" width="22" height="9" rx="2.4" fill="var(--paper)" />
    <g strokeLinecap="round">
      <path stroke="var(--paper)" strokeWidth="2.4" d="M9.5 17V6.8M22.5 17V6.8" />
      <path stroke="currentColor" strokeWidth="2.1" d="M9.6 21h.01M13.1 21h.01M18.4 21h4" />
    </g>
  </svg>
);
