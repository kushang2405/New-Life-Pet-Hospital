const crypto = require('crypto');
const asyncHandler = require('../middleware/asyncHandler');
const Staff = require('../models/Staff');

// Hospital geo-fencing location (Surat)
const HOSPITAL = { latitude: 21.2052, longitude: 72.8374, radiusMeters: 300 };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const LEAVE_TYPES = ['Annual', 'Sick', 'Personal', 'Maternity', 'Paternity', 'Bereavement', 'Unpaid', 'Compensatory'];

function distanceMeters(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

const minutesOf = (time) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};

function parseTimeToMinutes(raw, meridiem) {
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

function getShiftStartMinutes(staff, targetDate) {
  const timePattern = /(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\b|(\d{1,2}):(\d{2})/i;
  if (Array.isArray(staff?.shiftSchedule) && staff.shiftSchedule.length > 0 && DATE_RE.test(targetDate || '')) {
    const [y, mo, d] = targetDate.split('-').map(Number);
    const dayName = new Date(y, mo - 1, d).toLocaleDateString('en-US', { weekday: 'long' });
    const sched = staff.shiftSchedule.find((entry) => entry.day === dayName && entry.startTime);
    if (sched?.startTime) {
      const m = String(sched.startTime).match(timePattern);
      if (m) {
        const mins = m[4] ? parseTimeToMinutes(`${m[4]}:${m[5]}`) : parseTimeToMinutes(`${m[1]}:${m[2] || '00'}`, m[3]);
        if (mins !== null) return mins;
      }
    }
  }

  const shiftStr = String(staff?.shift || '').trim();
  if (!shiftStr) return null;
  const match = shiftStr.match(timePattern);
  if (!match) return null;
  return match[4]
    ? parseTimeToMinutes(`${match[4]}:${match[5]}`)
    : parseTimeToMinutes(`${match[1]}:${match[2] || '00'}`, match[3]);
}

const punch = asyncHandler(async (req, res) => {
  const { type, date, time, latitude, longitude } = req.body;
  if (!['in', 'out', 'break_start', 'break_end'].includes(type)) {
    return res.status(400).json({ error: 'INVALID_PUNCH', message: 'Invalid punch request type.' });
  }

  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const fallbackDate = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const fallbackTime = `${pad(now.getHours())}:${pad(now.getMinutes())}`;

  let targetDate = (typeof date === 'string' && date.trim()) || fallbackDate;
  let targetTime = (typeof time === 'string' && time.trim()) || fallbackTime;

  // Normalize time: if HH:MM:SS, extract HH:MM; if H:MM, pad hour
  if (/^\d{1,2}:\d{2}/.test(targetTime)) {
    const parts = targetTime.split(':');
    targetTime = `${parts[0].padStart(2, '0')}:${parts[1].padStart(2, '0')}`;
  } else {
    targetTime = fallbackTime;
  }

  // Normalize date: if not YYYY-MM-DD, fallback
  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
    targetDate = fallbackDate;
  }

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return res.status(400).json({ error: 'LOCATION_REQUIRED', message: 'Location is required for attendance' });
  }
  if (distanceMeters(latitude, longitude, HOSPITAL.latitude, HOSPITAL.longitude) > HOSPITAL.radiusMeters) {
    return res.status(403).json({ error: 'NOT_AT_HOSPITAL', message: 'You need to arrive at the hospital to punch in, out, or record break.' });
  }

  const staff = await Staff.findById(req.user.sub);
  if (!staff) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Staff member not found' });
  }

  const record = staff.attendance.find((a) => a.date === targetDate);

  if (type === 'in') {
    if (record?.checkIn) {
      return res.status(409).json({ error: 'ALREADY_PUNCHED_IN', message: 'You have already punched in today.' });
    }
    const shiftStartMins = getShiftStartMinutes(staff, targetDate);
    const punchStatus = shiftStartMins !== null && minutesOf(targetTime) > shiftStartMins ? 'Late' : 'Present';
    if (record) {
      record.checkIn = targetTime;
      record.status = punchStatus;
      record.breakStart = '';
      record.breakEnd = '';
      record.breakMinutes = 0;
      record.isOnBreak = false;
    } else {
      staff.attendance.push({
        date: targetDate,
        checkIn: targetTime,
        checkOut: '',
        status: punchStatus,
        hoursWorked: 0,
        breakStart: '',
        breakEnd: '',
        breakMinutes: 0,
        isOnBreak: false,
        notes: '',
      });
    }
  } else if (type === 'break_start') {
    if (!record?.checkIn) {
      return res.status(409).json({ error: 'NOT_PUNCHED_IN', message: 'You must punch in before starting a break.' });
    }
    if (record.checkOut) {
      return res.status(409).json({ error: 'ALREADY_PUNCHED_OUT', message: 'You have already punched out for today.' });
    }
    if (record.breakEnd) {
      return res.status(409).json({ error: 'BREAK_ALREADY_COMPLETED', message: 'You have already completed your break for today. It cannot be reopened.' });
    }
    if (record.isOnBreak || record.breakStart) {
      return res.status(409).json({ error: 'ALREADY_ON_BREAK', message: 'You are already on break.' });
    }
    record.breakStart = targetTime;
    record.isOnBreak = true;
  } else if (type === 'break_end') {
    if (!record?.checkIn) {
      return res.status(409).json({ error: 'NOT_PUNCHED_IN', message: 'You must punch in first.' });
    }
    if (record.checkOut) {
      return res.status(409).json({ error: 'ALREADY_PUNCHED_OUT', message: 'You have already punched out for today.' });
    }
    if (!record.breakStart) {
      return res.status(409).json({ error: 'BREAK_NOT_STARTED', message: 'You have not started a break.' });
    }
    if (record.breakEnd) {
      return res.status(409).json({ error: 'BREAK_ALREADY_COMPLETED', message: 'Your break has already ended and cannot be reopened.' });
    }
    record.breakEnd = targetTime;
    record.isOnBreak = false;
    record.breakMinutes = Math.max(0, minutesOf(targetTime) - minutesOf(record.breakStart));
  } else if (type === 'out') {
    if (!record?.checkIn) {
      return res.status(409).json({ error: 'NOT_PUNCHED_IN', message: 'You need to punch in before punching out.' });
    }
    if (record.checkOut) {
      return res.status(409).json({ error: 'ALREADY_PUNCHED_OUT', message: 'You have already punched out today.' });
    }
    // If still on break, auto-conclude the break at check-out time
    if (record.isOnBreak || (record.breakStart && !record.breakEnd)) {
      record.breakEnd = targetTime;
      record.isOnBreak = false;
      record.breakMinutes = Math.max(0, minutesOf(targetTime) - minutesOf(record.breakStart));
    }
    record.checkOut = targetTime;
    const elapsed = Math.max(0, minutesOf(targetTime) - minutesOf(record.checkIn));
    const breakMins = record.breakMinutes || 0;
    const worked = Math.max(0, elapsed - breakMins);
    record.hoursWorked = Math.round((worked / 60) * 100) / 100;
  }

  await staff.save();
  res.json(staff.toSafeObject());
});

const applyLeave = asyncHandler(async (req, res) => {
  const { type, startDate, endDate, reason } = req.body;
  if (!LEAVE_TYPES.includes(type)) {
    return res.status(400).json({ error: 'INVALID_LEAVE_TYPE', message: 'Choose a valid leave type' });
  }
  if (!DATE_RE.test(startDate || '') || !DATE_RE.test(endDate || '') || endDate < startDate) {
    return res.status(400).json({ error: 'INVALID_LEAVE_DATES', message: 'End date must be on or after the start date' });
  }

  const staff = await Staff.findById(req.user.sub);
  if (!staff) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Staff member not found' });
  }

  const days = Math.round((Date.parse(endDate) - Date.parse(startDate)) / 86400000) + 1;
  staff.leaveRequests.push({
    id: `lv_${crypto.randomUUID()}`,
    type,
    startDate,
    endDate,
    days,
    status: 'Pending',
    reason: (reason || '').trim(),
    appliedDate: new Date().toISOString().slice(0, 10),
    reviewedBy: '',
    reviewedDate: '',
    notes: '',
  });
  await staff.save();
  res.status(201).json(staff.toSafeObject());
});

const decideLeave = asyncHandler(async (req, res) => {
  const { decision } = req.body;
  if (!['Approved', 'Rejected'].includes(decision)) {
    return res.status(400).json({ error: 'INVALID_DECISION', message: 'Decision must be Approved or Rejected' });
  }

  const [reviewer, staff] = await Promise.all([
    Staff.findById(req.user.sub),
    Staff.findById(req.params.staffId),
  ]);
  if (!staff) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Staff member not found' });
  }

  const leave = staff.leaveRequests.find((l) => l.id === req.params.leaveId);
  if (!leave) {
    return res.status(404).json({ error: 'NOT_FOUND', message: 'Leave request not found' });
  }
  if (leave.status !== 'Pending') {
    return res.status(409).json({ error: 'ALREADY_DECIDED', message: 'This leave request has already been decided' });
  }

  leave.status = decision;
  leave.reviewedBy = reviewer.name;
  leave.reviewedDate = new Date().toISOString().slice(0, 10);
  await staff.save();
  res.json(staff.toSafeObject());
});

module.exports = { punch, applyLeave, decideLeave };
