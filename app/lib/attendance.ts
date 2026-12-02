import { authFetch } from './auth';
import type { LeaveRequest, Staff } from './api';

// Actual hospital location (commented for testing):
export const HOSPITAL_LOCATION = {
  latitude: 21.2052,
  longitude: 72.8374,
  radiusMeters: 300,
};
// export const HOSPITAL_LOCATION = {
//   latitude: 21.1528,
//   longitude: 72.8310,
//   radiusMeters: 150,
// };

export const LEAVE_TYPES: LeaveRequest['type'][] = [
  'Annual', 'Sick', 'Personal', 'Maternity', 'Paternity', 'Bereavement', 'Unpaid', 'Compensatory',
];

const pad = (n: number) => String(n).padStart(2, '0');

export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const localTime = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

export function isAtHospital(latitude: number, longitude: number): boolean {
  return distanceMeters(latitude, longitude, HOSPITAL_LOCATION.latitude, HOSPITAL_LOCATION.longitude) <= HOSPITAL_LOCATION.radiusMeters;
}

export type PunchType = 'in' | 'out' | 'break_start' | 'break_end';

export function punchAttendance(type: PunchType, latitude: number, longitude: number): Promise<Staff> {
  return authFetch('/attendance/punch', {
    method: 'POST',
    body: JSON.stringify({ type, date: localDate(), time: localTime(), latitude, longitude }),
  });
}

export type LeaveInput = {
  type: LeaveRequest['type'];
  startDate: string;
  endDate: string;
  reason: string;
};

export function applyForLeave(input: LeaveInput): Promise<Staff> {
  return authFetch('/attendance/leave', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function decideLeaveRequest(staffId: string, leaveId: string, decision: 'Approved' | 'Rejected'): Promise<Staff> {
  return authFetch(`/attendance/leave/${staffId}/${leaveId}`, {
    method: 'PUT',
    body: JSON.stringify({ decision }),
  });
}

function parseTimeToMinutes(raw: string, meridiem?: string): number | null {
  const parts = raw.split(':');
  let h = parseInt(parts[0], 10);
  const m = parts[1] ? parseInt(parts[1], 10) : 0;
  if (Number.isNaN(h) || Number.isNaN(m) || m < 0 || m > 59) return null;
  if (meridiem) {
    const ampm = meridiem.toUpperCase();
    if (h < 1 || h > 12) return null;
    if (ampm === 'PM' && h !== 12) h += 12;
    if (ampm === 'AM' && h === 12) h = 0;
  } else if (h < 0 || h > 23) {
    return null;
  }
  return h * 60 + m;
}

export function isLateCheckIn(
  checkIn?: string,
  shift?: string,
  shiftSchedule?: Staff['shiftSchedule'],
  date?: string,
): boolean {
  if (!checkIn) return false;
  const checkMatch = checkIn.match(/(\d{1,2}):(\d{2})/);
  if (!checkMatch) return false;
  const checkMins = parseTimeToMinutes(`${checkMatch[1]}:${checkMatch[2]}`);
  if (checkMins === null) return false;

  const timePattern = /(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\b|(\d{1,2}):(\d{2})/i;
  let shiftStartMins: number | null = null;

  if (Array.isArray(shiftSchedule) && shiftSchedule.length > 0 && date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    const [y, mo, d] = date.split('-').map(Number);
    const dayName = new Date(y, mo - 1, d).toLocaleDateString('en-US', { weekday: 'long' });
    const sched = shiftSchedule.find((entry) => entry.day === dayName && entry.startTime);
    if (sched?.startTime) {
      const m = String(sched.startTime).match(timePattern);
      if (m) {
        shiftStartMins = m[4]
          ? parseTimeToMinutes(`${m[4]}:${m[5]}`)
          : parseTimeToMinutes(`${m[1]}:${m[2] || '00'}`, m[3]);
      }
    }
  }

  if (shiftStartMins === null && shift) {
    const m = shift.trim().match(timePattern);
    if (m) {
      shiftStartMins = m[4]
        ? parseTimeToMinutes(`${m[4]}:${m[5]}`)
        : parseTimeToMinutes(`${m[1]}:${m[2] || '00'}`, m[3]);
    }
  }

  return shiftStartMins !== null && checkMins > shiftStartMins;
}
