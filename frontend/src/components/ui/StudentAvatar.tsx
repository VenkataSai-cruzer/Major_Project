import { useState } from 'react';
import { studentInitials } from '../../lib/seating';

interface Props {
  name: string;
  photoUrl?: string | null;
  /** Tailwind size classes, e.g. "h-10 w-10 text-sm". */
  className?: string;
}

/**
 * Student photo for identity verification, with an initials fallback.
 * A broken/expired photo URL must never leave a blank box the invigilator
 * cannot interpret — initials + registered number still identify the row.
 */
export default function StudentAvatar({ name, photoUrl, className = 'h-10 w-10 text-sm' }: Props) {
  const [photoFailed, setPhotoFailed] = useState(false);

  if (photoUrl && !photoFailed) {
    return (
      <img
        src={photoUrl}
        alt={`Photo of ${name}`}
        className={`${className} shrink-0 rounded-xl object-cover ring-1 ring-white/20`}
        onError={() => setPhotoFailed(true)}
      />
    );
  }

  return (
    <span
      aria-label={`No photo for ${name}`}
      className={`${className} flex shrink-0 items-center justify-center rounded-xl bg-indigo-600/25 font-bold text-indigo-200 ring-1 ring-indigo-500/30`}
    >
      {studentInitials(name)}
    </span>
  );
}
