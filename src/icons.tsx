import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

const Icon = ({ size = 20, children, ...props }: IconProps) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>{children}</svg>
);

export const SearchIcon = (props: IconProps) => <Icon {...props}><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></Icon>;
export const CompassIcon = (props: IconProps) => <Icon {...props}><circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2.1 4.9-4.9 2.1 2.1-4.9 4.9-2.1Z"/></Icon>;
export const QueueIcon = (props: IconProps) => <Icon {...props}><path d="M4 6h12M4 12h9M4 18h7"/><circle cx="18" cy="15" r="3"/><path d="M18 13.6v1.7l1.1.7"/></Icon>;
export const LibraryIcon = (props: IconProps) => <Icon {...props}><path d="M4 4v16M9 4v16M14 6v14M19 3v17"/><path d="M3 20h18"/></Icon>;
export const SettingsIcon = (props: IconProps) => <Icon {...props}><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3v-.2h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z"/></Icon>;
export const PlayIcon = (props: IconProps) => <Icon {...props}><path d="m8 5 11 7-11 7V5Z"/></Icon>;
export const PauseIcon = (props: IconProps) => <Icon {...props}><path d="M9 5v14M15 5v14"/></Icon>;
export const DownloadIcon = (props: IconProps) => <Icon {...props}><path d="M12 3v12m0 0 4-4m-4 4-4-4M4 20h16"/></Icon>;
export const ExternalIcon = (props: IconProps) => <Icon {...props}><path d="M14 4h6v6M20 4l-9 9"/><path d="M18 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6"/></Icon>;
export const ShieldIcon = (props: IconProps) => <Icon {...props}><path d="M12 3 5 6v5c0 4.7 2.8 8 7 10 4.2-2 7-5.3 7-10V6l-7-3Z"/><path d="m9 12 2 2 4-4"/></Icon>;
export const SlidersIcon = (props: IconProps) => <Icon {...props}><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></Icon>;
export const FolderIcon = (props: IconProps) => <Icon {...props}><path d="M3 6h6l2 2h10v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6Z"/></Icon>;
export const CheckIcon = (props: IconProps) => <Icon {...props}><path d="m5 12 4 4L19 6"/></Icon>;
export const CloseIcon = (props: IconProps) => <Icon {...props}><path d="m6 6 12 12M18 6 6 18"/></Icon>;
export const ChevronIcon = (props: IconProps) => <Icon {...props}><path d="m9 6 6 6-6 6"/></Icon>;
export const TrashIcon = (props: IconProps) => <Icon {...props}><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13"/></Icon>;
export const RetryIcon = (props: IconProps) => <Icon {...props}><path d="M20 7v5h-5"/><path d="M18.2 16a8 8 0 1 1-.2-8.2L20 12"/></Icon>;
export const LinkIcon = (props: IconProps) => <Icon {...props}><path d="M10 13a5 5 0 0 0 7.5.5l2-2a5 5 0 0 0-7-7l-1.2 1.2"/><path d="M14 11a5 5 0 0 0-7.5-.5l-2 2a5 5 0 0 0 7 7l1.2-1.2"/></Icon>;

export const LogoMark = ({ size = 30 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
    <rect width="36" height="36" rx="11" fill="var(--logo-bg)"/>
    <path d="M7 20c3.4 0 3.4-6 6.8-6s3.4 9 6.8 9 3.4-12 6.8-12 3.4 7 6.6 7" stroke="var(--accent)" strokeWidth="3.3" strokeLinecap="round"/>
    <circle cx="7" cy="20" r="1.65" fill="var(--text)"/>
    <circle cx="34" cy="18" r="1.65" fill="var(--accent)"/>
  </svg>
);

export const HeartIcon = (props: IconProps) => <Icon {...props}><path d="M20.8 4.8a5.7 5.7 0 0 0-8.1 0l-.7.8-.8-.8a5.7 5.7 0 0 0-8 8.1L12 21l8.8-8.1a5.7 5.7 0 0 0 0-8.1Z"/></Icon>;
