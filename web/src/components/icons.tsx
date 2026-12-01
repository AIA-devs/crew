import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

function base({ size = 20, ...rest }: P): SVGProps<SVGSVGElement> {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    focusable: false,
    ...rest
  };
}

export function PhoneIcon(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M5 4h3.2l1.6 4-2 1.3a11 11 0 0 0 6.9 6.9l1.3-2 4 1.6V19a2 2 0 0 1-2 2A17 17 0 0 1 3 6a2 2 0 0 1 2-2z" />
    </svg>
  );
}

export function PhoneDownIcon(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M3.4 13.6c4.8-4.2 12.4-4.2 17.2 0l-1.7 2.8-3.3-1v-2.6a10.5 10.5 0 0 0-7.2 0v2.6l-3.3 1z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function PhoneInIcon(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M5 4h3.2l1.6 4-2 1.3a11 11 0 0 0 6.9 6.9l1.3-2 4 1.6V19a2 2 0 0 1-2 2A17 17 0 0 1 3 6a2 2 0 0 1 2-2z" />
      <path d="M20 4l-5 5M15 5v4h4" />
    </svg>
  );
}

export function PhoneOutIcon(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M5 4h3.2l1.6 4-2 1.3a11 11 0 0 0 6.9 6.9l1.3-2 4 1.6V19a2 2 0 0 1-2 2A17 17 0 0 1 3 6a2 2 0 0 1 2-2z" />
      <path d="M15 9l5-5M16 4h4v4" />
    </svg>
  );
}

export function MicIcon(p: P) {
  return (
    <svg {...base(p)}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </svg>
  );
}

export function MicOffIcon(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M15 10V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 5 2.2" />
      <path d="M5.5 11a6.5 6.5 0 0 0 10.9 4.8M18.5 11a6.4 6.4 0 0 1-.5 2.4M12 17.5V21M4 4l16 16" />
    </svg>
  );
}

export function SendIcon(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M4.5 12h7M4 4.5l16 7.5-16 7.5 2.6-7.5z" />
    </svg>
  );
}

export function CloseIcon(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function BackIcon(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M15 5l-7 7 7 7" />
    </svg>
  );
}

export function ExternalIcon(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
    </svg>
  );
}

export function CheckIcon(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

export function ChevronIcon(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

export function AlertIcon(p: P) {
  return (
    <svg {...base(p)}>
      <path d="M12 3.5L2.5 20h19z" />
      <path d="M12 10v4.5M12 17.3v.2" />
    </svg>
  );
}
