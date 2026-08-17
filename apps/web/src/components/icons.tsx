import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

function IconFrame({ children, ...props }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      fill="none"
      height="18"
      viewBox="0 0 24 24"
      width="18"
      {...props}
    >
      {children}
    </svg>
  );
}

export function AgentsIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <circle cx="12" cy="8" r="3.25" stroke="currentColor" strokeWidth="1.7" />
      <path
        d="M5.5 19c.45-3.25 2.75-5 6.5-5s6.05 1.75 6.5 5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.7"
      />
    </IconFrame>
  );
}

export function DashboardIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <rect
        height="5.5"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.7"
        width="5.5"
        x="4.25"
        y="4.25"
      />
      <rect
        height="5.5"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.7"
        width="5.5"
        x="14.25"
        y="4.25"
      />
      <rect
        height="5.5"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.7"
        width="5.5"
        x="4.25"
        y="14.25"
      />
      <rect
        height="5.5"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.7"
        width="5.5"
        x="14.25"
        y="14.25"
      />
    </IconFrame>
  );
}

export function SkillsIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path
        d="M8 4.75h8a2 2 0 0 1 2 2v10.5a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V6.75a2 2 0 0 1 2-2Z"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <path
        d="M9.25 9h5.5M9.25 12.5h5.5M9.25 16h3.25"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.7"
      />
    </IconFrame>
  );
}

export function TeamsIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <circle cx="8" cy="9" r="2.5" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="16.5" cy="8" r="2" stroke="currentColor" strokeWidth="1.7" />
      <path
        d="M3.75 18c.35-2.8 1.85-4.2 4.5-4.2s4.15 1.4 4.5 4.2M13.5 13.3c.75-.65 1.75-.95 3-.9 2.25.1 3.5 1.35 3.75 3.75"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.7"
      />
    </IconFrame>
  );
}

export function ArchiveIcon(props: IconProps) {
  return (
    <IconFrame {...props}>
      <path
        d="M4.5 7.5h15M6 7.5v10.25A1.25 1.25 0 0 0 7.25 19h9.5A1.25 1.25 0 0 0 18 17.75V7.5M5 4.5h14v3H5z"
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.7"
      />
      <path
        d="M9.5 11.5h5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.7"
      />
    </IconFrame>
  );
}
