import { BadgeCheck, Hourglass, Monitor } from 'lucide-react';
import StudentAvatar from '../ui/StudentAvatar';
import type { MySeat } from '../../lib/seating';

/**
 * Big identity card on the waiting page when seating is assigned: photo,
 * name, registered number, seat + PC, and whether the invigilator has
 * approved this student's identity yet. The invigilator compares this
 * against the student and their ID card — that check is what stops proxy
 * candidates writing someone else's exam.
 */
export default function SeatIdentityCard({ seat }: { seat: MySeat }) {
  const approved = !!seat.identityApproved;
  return (
    <div className="mb-6 rounded-2xl border border-brand-200 bg-brand-50/70 p-5 text-center">
      <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-brand-700">
        Your assigned seat
      </p>
      <div className="mt-3 flex justify-center">
        <StudentAvatar
          name={seat.name || ''}
          photoUrl={seat.photoUrl}
          className="h-24 w-24 text-3xl"
        />
      </div>
      <p className="mt-3 text-xl font-bold text-slate-900">{seat.name}</p>
      <p className="text-sm text-slate-500">
        Registered number: <span className="font-semibold text-slate-800">{seat.rollNo}</span>
      </p>
      <p className="mt-3 inline-flex items-center gap-2 rounded-full bg-white px-4 py-1.5 text-base font-bold text-slate-900 ring-1 ring-brand-200">
        <Monitor size={16} className="text-brand-700" />
        Seat {seat.seatNo} · {seat.deviceName || seat.deviceId}
      </p>

      {approved ? (
        <p className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-green-200 bg-green-50 px-3 py-1 text-sm font-semibold text-green-800">
          <BadgeCheck size={15} /> Identity approved — you may start when the exam opens
        </p>
      ) : (
        <div className="mt-4">
          <p className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-sm font-semibold text-amber-800">
            <Hourglass size={15} /> Waiting for invigilator approval
          </p>
          <p className="mt-2 text-xs leading-relaxed text-slate-500">
            Stay at this seat. The invigilator will check your photo and registered number against
            your ID card. This page updates by itself once you are approved.
          </p>
        </div>
      )}
    </div>
  );
}
