import type { ReactElement, SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & {
  size?: number;
};

function Base({ size = 16, children, ...rest }: IconProps & { children: ReactElement | ReactElement[] }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

export function IconPlus(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </Base>
  );
}

export function IconLock(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </Base>
  );
}

export function IconLockOpen(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 7.6-1.7" />
    </Base>
  );
}

export function IconSearch(p: IconProps) {
  return (
    <Base {...p}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </Base>
  );
}

export function IconArrowLeft(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M19 12H5" />
      <path d="m11 6-6 6 6 6" />
    </Base>
  );
}

export function IconArrowRight(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </Base>
  );
}

export function IconChevronRight(p: IconProps) {
  return (
    <Base {...p}>
      <path d="m9 6 6 6-6 6" />
    </Base>
  );
}

export function IconChevronDown(p: IconProps) {
  return (
    <Base {...p}>
      <path d="m6 9 6 6 6-6" />
    </Base>
  );
}

export function IconFolder(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
    </Base>
  );
}

export function IconFolderOpen(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3V7Z" />
      <path d="m3 9 2.2 8.4A2 2 0 0 0 7.1 19h11a2 2 0 0 0 1.9-1.4L22 9H3Z" />
    </Base>
  );
}

export function IconFile(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5" />
    </Base>
  );
}

export function IconFiles(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M15 3h-4a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h7a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M15 3v5h5" />
      <path d="M5 8v11a2 2 0 0 0 2 2h8" />
    </Base>
  );
}

export function IconStar(p: IconProps & { filled?: boolean }) {
  const { filled, ...rest } = p;
  return (
    <Base {...rest} fill={filled ? "currentColor" : "none"}>
      <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6-5.4-2.9L6.6 19.8l1-6L3.2 9.5l6.1-.9L12 3Z" />
    </Base>
  );
}

export function IconArchive(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </Base>
  );
}

export function IconTrash(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </Base>
  );
}

export function IconSave(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M5 3h11l3 3v15a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z" />
      <path d="M7 3v6h9V3" />
      <path d="M7 14h10" />
      <path d="M7 18h7" />
    </Base>
  );
}

export function IconPaperclip(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M21 11.5 12.5 20a5 5 0 0 1-7-7L14 4.5a3.5 3.5 0 0 1 5 5L10.5 18a2 2 0 0 1-3-3l8-8" />
    </Base>
  );
}

export function IconClock(p: IconProps) {
  return (
    <Base {...p}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </Base>
  );
}

export function IconCalendar(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="4" y="5" width="16" height="15" rx="2" />
      <path d="M4 10h16" />
      <path d="M8 3v4" />
      <path d="M16 3v4" />
    </Base>
  );
}

/** 월간 달력. IconCalendar(오늘 노트)와 구분된다. */
export function IconBell(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z" />
      <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
    </Base>
  );
}

export function IconCalendarMonth(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="4" y="5" width="16" height="15" rx="2" />
      <path d="M4 10h16" />
      <path d="M8 3v4" />
      <path d="M16 3v4" />
      <path d="M8 13.5h.01M12 13.5h.01M16 13.5h.01M8 17h.01M12 17h.01" />
    </Base>
  );
}

export function IconRefresh(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M20 12a8 8 0 1 1-2.3-5.7L20 8.5" />
      <path d="M20 4v4.5h-4.5" />
    </Base>
  );
}

export function IconX(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M6 6 18 18" />
      <path d="M18 6 6 18" />
    </Base>
  );
}

export function IconLogOut(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="m16 17 5-5-5-5" />
      <path d="M21 12H9" />
    </Base>
  );
}

export function IconUser(p: IconProps) {
  return (
    <Base {...p}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" />
    </Base>
  );
}

export function IconKeyboard(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="2.5" y="6" width="19" height="12" rx="2" />
      <path d="M6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14h8" />
    </Base>
  );
}

export function IconLink(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5" />
      <path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5" />
    </Base>
  );
}

export function IconChecklist(p: IconProps) {
  return (
    <Base {...p}>
      <path d="m3 6 1.5 1.5L7 5" />
      <path d="m3 16 1.5 1.5L7 15" />
      <path d="M11 6.5h10" />
      <path d="M11 16.5h10" />
    </Base>
  );
}

export function IconList(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M4 6h16" />
      <path d="M4 12h16" />
      <path d="M4 18h16" />
    </Base>
  );
}

export function IconOutline(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M4 6h12" />
      <path d="M8 12h12" />
      <path d="M8 18h9" />
    </Base>
  );
}

export function IconSidebarToggle(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M9 7v10" />
    </Base>
  );
}

export function IconHash(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M5 9h14" />
      <path d="M5 15h14" />
      <path d="M10 4 8 20" />
      <path d="M16 4l-2 16" />
    </Base>
  );
}

export function IconFolderPlus(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
      <path d="M12 11v6" />
      <path d="M9 14h6" />
    </Base>
  );
}

export function IconFilePlus(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" />
      <path d="M14 3v5h5" />
      <path d="M12 12v6" />
      <path d="M9 15h6" />
    </Base>
  );
}

export function IconSort(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M7 5v14" />
      <path d="M4 8l3-3 3 3" />
      <path d="M13 7h7" />
      <path d="M13 12h5" />
      <path d="M13 17h3" />
    </Base>
  );
}

export function IconImage(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="10" r="2" />
      <path d="m21 16-5-5L5 20" />
    </Base>
  );
}

export function IconMic(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M12 18v3" />
    </Base>
  );
}

export function IconStop(p: IconProps) {
  return (
    <Base {...p}>
      <rect x="6" y="6" width="12" height="12" rx="1.5" />
    </Base>
  );
}

export function IconMusic(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M9 18V6l11-2v12" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="17" cy="16" r="3" />
    </Base>
  );
}

export function IconBrush(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M9.06 11.9 8 13l-3 3 3 3 3-3 1.1-1.1" />
      <path d="m20 4-9.7 9.7 3 3L20 7z" />
    </Base>
  );
}

export function IconHighlighter(p: IconProps) {
  return (
    <Base {...p}>
      <path d="m4 21 1-3 9-9 3 3-9 9z" />
      <path d="M14 6l4-4 4 4-4 4z" />
    </Base>
  );
}

export function IconEraser(p: IconProps) {
  return (
    <Base {...p}>
      <path d="m20 13-7 7H7l-4-4 9-9z" />
      <path d="m13 6 5 5" />
    </Base>
  );
}

export function IconUndo(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M3 7h11a5 5 0 0 1 0 10H8" />
      <path d="m7 3-4 4 4 4" />
    </Base>
  );
}

export function IconRedo(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M21 7H10a5 5 0 0 0 0 10h6" />
      <path d="m17 3 4 4-4 4" />
    </Base>
  );
}

export function IconMoreHorizontal(p: IconProps) {
  return (
    <Base {...p}>
      <circle cx="6" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="18" cy="12" r="1.2" fill="currentColor" stroke="none" />
    </Base>
  );
}

export function IconMenu(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M4 7h16" />
      <path d="M4 12h16" />
      <path d="M4 17h16" />
    </Base>
  );
}

export function IconMoon(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" />
    </Base>
  );
}

export function IconPencil(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M4 20h4L19 9l-4-4L4 16v4Z" />
      <path d="M13 7l4 4" />
    </Base>
  );
}

export function IconGraph(p: IconProps) {
  return (
    <Base {...p}>
      <circle cx="6" cy="7" r="2.5" />
      <circle cx="18" cy="5.5" r="2" />
      <circle cx="13" cy="17.5" r="3" />
      <path d="M7.5 9.2l3.6 5.6" />
      <path d="M17.2 7.4l-2.9 7.4" />
      <path d="M8.5 6.7l7.5-.9" />
    </Base>
  );
}

export function IconBook(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M12 7v13" />
      <path d="M3 5h5a4 4 0 0 1 4 3 4 4 0 0 1 4-3h5v13h-6a3 3 0 0 0-3 2 3 3 0 0 0-3-2H3z" />
    </Base>
  );
}

export function IconMoreVertical(p: IconProps) {
  return (
    <Base {...p}>
      <circle cx="12" cy="5" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="12" cy="19" r="1" />
    </Base>
  );
}

export function IconFileSearch(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      <circle cx="11.5" cy="13.5" r="2.5" />
      <path d="m13.5 15.5 2 2" />
    </Base>
  );
}

export function IconFilePdf(p: IconProps) {
  return (
    <Base {...p}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      <path d="M12 11v6" />
      <path d="m9.5 14.5 2.5 2.5 2.5-2.5" />
    </Base>
  );
}

