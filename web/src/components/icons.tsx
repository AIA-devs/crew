import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement> & { size?: number };

const HANDSET = "M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z";

function stroke(paths: string[], defaultWidth = 1.8) {
  return function Icon({ size = 20, strokeWidth, ...rest }: P) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth ?? defaultWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
        {...rest}
      >
        {paths.map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    );
  };
}

function filled(paths: string[]) {
  return function Icon({ size = 20, ...rest }: P) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false" {...rest}>
        {paths.map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    );
  };
}

export const PhoneIcon = stroke([HANDSET]);
export const PhoneOutIcon = stroke(["M16 2h6v6", "M22 2l-6 6", HANDSET]);
export const PhoneInIcon = stroke(["M16 2v6h6", "M22 2l-6 6", HANDSET]);
export const MicIcon = stroke(["M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z", "M19 10v2a7 7 0 0 1-14 0v-2", "M12 19v3"]);
export const MicOffIcon = stroke(["M2 2l20 20", "M18.89 13.23A7.12 7.12 0 0 0 19 12v-2", "M5 10v2a7 7 0 0 0 12 5", "M15 9.34V5a3 3 0 0 0-5.68-1.33", "M9 9v3a3 3 0 0 0 5.12 2.12", "M12 19v3"]);
export const ArrowUpIcon = stroke(["M12 19V5", "M5 12l7-7 7 7"], 2.2);
export const ChevronRightIcon = stroke(["M9 18l6-6-6-6"]);
export const ChevronLeftIcon = stroke(["M15 18l-6-6 6-6"]);
export const ChevronDownIcon = stroke(["M6 9l6 6 6-6"]);
export const ExternalIcon = stroke(["M15 3h6v6", "M10 14L21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"]);
export const PanelRightIcon = stroke(["M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M15 3v18"]);
export const PanelLeftIcon = stroke(["M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M9 3v18"]);
export const CheckIcon = stroke(["M20 6L9 17l-5-5"]);
export const CloseIcon = stroke(["M18 6L6 18", "M6 6l12 12"]);
export const ReplyIcon = stroke(["M9 17l-5-5 5-5", "M20 18v-2a4 4 0 0 0-4-4H4"]);
export const PaperclipIcon = stroke(["M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"]);
export const WaveIcon = stroke(["M2 10v3", "M6 6v11", "M10 3v18", "M14 8v7", "M18 5v13", "M22 10v3"]);
export const FileIcon = stroke(["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6"]);
export const AlertIcon = stroke(["M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z", "M12 9v4", "M12 17h.01"]);
export const MinimizeIcon = stroke(["M4 14h6v6", "M20 10h-6V4", "M14 10l7-7", "M3 21l7-7"]);
export const MaximizeIcon = stroke(["M15 3h6v6", "M9 21H3v-6", "M21 3l-7 7", "M3 21l7-7"]);
export const MessageIcon = stroke(["M7.9 20A9 9 0 1 0 4 16.1L2 22z"]);
export const WifiOffIcon = stroke(["M12 20h.01", "M8.5 16.43a5 5 0 0 1 7 0", "M2 8.82a15 15 0 0 1 4.18-2.65", "M22 8.82a15 15 0 0 0-11.29-3.76", "M16.85 13A10 10 0 0 0 15 11.8", "M5 12.86a10 10 0 0 1 5.17-2.69", "M2 2l20 20"]);
export const SparkleIcon = stroke(["M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9z"]);
export const ClockIcon = stroke(["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 6v6l4 2"]);
export const SettingsIcon = stroke(["M4 21v-7", "M4 10V3", "M12 21v-9", "M12 8V3", "M20 21v-5", "M20 12V3", "M2 14h4", "M10 8h4", "M18 16h4"]);
export const GaugeIcon = stroke(["M4 19a10 10 0 1 1 16 0H4Z", "M12 14l4-5"]);
export const RefreshIcon = stroke(["M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8", "M21 3v5h-5", "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16", "M8 16H3v5"]);
export const SunIcon = stroke(["M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M12 2v2", "M12 20v2", "M4.93 4.93l1.41 1.41", "M17.66 17.66l1.41 1.41", "M2 12h2", "M20 12h2", "M6.34 17.66l-1.41 1.41", "M19.07 4.93l-1.41 1.41"]);
export const MoonIcon = stroke(["M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9z"]);
export const PinIcon = stroke(["M12 17v5", "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"]);
export const PinOffIcon = stroke(["M12 17v5", "M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89", "M2 2l20 20", "M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11"]);
export const LockIcon = stroke(["M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z", "M7 11V7a5 5 0 0 1 10 0v4"]);
export const MonitorIcon = stroke(["M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z", "M8 21h8", "M12 17v4"]);
export const HangupIcon = filled([
  "M2.6 14.6c-.85-.85-.8-2.25.13-3.02C5.2 9.5 8.5 8.3 12 8.3s6.8 1.2 9.27 3.28c.93.77.98 2.17.13 3.02l-1.25 1.25c-.68.68-1.76.76-2.53.18l-1.62-1.2a1.9 1.9 0 0 1-.77-1.53v-1.55a10.6 10.6 0 0 0-6.46 0v1.55c0 .6-.29 1.17-.77 1.53l-1.62 1.2c-.77.58-1.85.5-2.53-.18z"
]);
export const PhoneFillIcon = filled([
  "M20.5 15.9l-3.3-.4a1.9 1.9 0 0 0-1.6.55l-2.1 2.1a15.4 15.4 0 0 1-6.6-6.6l2.1-2.1a1.9 1.9 0 0 0 .55-1.6L9.1 4.5A1.9 1.9 0 0 0 7.2 2.8H4.9c-1.1 0-2 .9-1.9 2A17.3 17.3 0 0 0 19.2 21c1.1.07 2-.82 2-1.9v-2.3a1.9 1.9 0 0 0-1.7-1.9z"
]);
export const WaveformIcon = stroke(["M3 10v4", "M7.5 6v12", "M12 3v18", "M16.5 7v10", "M21 10v4"], 2.6);
export const SparkleFillIcon = filled(["M12 2c.8 5.6 4.4 9.2 10 10-5.6.8-9.2 4.4-10 10-.8-5.6-4.4-9.2-10-10 5.6-.8 9.2-4.4 10-10z"]);
export const BulbIcon = stroke(["M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5", "M9 18h6", "M10 22h4"]);
export const UsersIcon = stroke(["M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2", "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", "M22 21v-2a4 4 0 0 0-3-3.87", "M16 3.13a4 4 0 0 1 0 7.75"]);
export const GlobeIcon = stroke(["M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z", "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20", "M2 12h20"]);
export const NotebookIcon = stroke(["M12 7v14", "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"]);
export const TerminalIcon = stroke(["M4 17l6-6-6-6", "M12 19h8"]);
export const PullRequestIcon = stroke(["M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M13 6h3a2 2 0 0 1 2 2v7", "M6 9v12"]);
export const InboxIcon = stroke(["M22 12h-6l-2 3h-4l-2-3H2", "M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"]);
export const AlarmIcon = stroke(["M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z", "M12 9v4l2 2", "M5 3L2 6", "M22 6l-3-3", "M6.38 18.7L4 21", "M17.64 18.67L20 21"]);
export const RepeatIcon = stroke(["M17 2l4 4-4 4", "M3 11v-1a4 4 0 0 1 4-4h14", "M7 22l-4-4 4-4", "M21 13v1a4 4 0 0 1-4 4H3"]);
export const EyeIcon = stroke(["M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0", "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"]);
export const CopyIcon = stroke(["M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2z", "M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"]);
export const DownloadIcon = stroke(["M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4", "M7 10l5 5 5-5", "M12 15V3"]);
export const FileTextIcon = stroke(["M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z", "M14 2v6h6", "M16 13H8", "M16 17H8", "M10 9H8"]);
export const ImageIcon = stroke(["M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M9 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z", "M21 15l-3.09-3.09a2 2 0 0 0-2.82 0L6 21"]);
export const MusicIcon = stroke(["M9 18V5l12-2v13", "M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z", "M18 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"]);
export const PlusIcon = stroke(["M12 5v14", "M5 12h14"], 2);
export const ArchiveIcon = stroke(["M3 4h18v4H3z", "M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8", "M10 12h4"]);
export const ServerIcon = stroke(["M5 3h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z", "M5 14h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2z", "M7 6.5h.01", "M7 17.5h.01"]);
export const TaskIcon = stroke(["M4 6h16", "M4 12h16", "M4 18h10"]);
export const ReturnIcon = stroke(["M9 14L4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"], 2.2);

export function DiceIcon({ size = 20, strokeWidth, ...rest }: P) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth ?? 1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
      <g fill="currentColor" stroke="none">
        <circle cx="8.5" cy="8.5" r="1.4" />
        <circle cx="15.5" cy="8.5" r="1.4" />
        <circle cx="12" cy="12" r="1.4" />
        <circle cx="8.5" cy="15.5" r="1.4" />
        <circle cx="15.5" cy="15.5" r="1.4" />
      </g>
    </svg>
  );
}
