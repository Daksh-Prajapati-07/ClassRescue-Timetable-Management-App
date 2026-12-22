/**
 * ClassRescue — Short Student Notice Generator
 * Designed to be short, crystal clear, and ready to paste into a WhatsApp class group.
 */

import { getResourceMap } from './solver.js';

function roomLabel(resMap, roomId) {
  return resMap[roomId]?.displayName || roomId;
}

function formatChangeLine(change, resMap) {
  const { classGroup, subject, from, to } = change;
  const movedSlot = from.slotId !== to.slotId;
  const changedFac = from.faculty !== to.faculty;
  const changedRoom = from.room !== to.room;

  const updates = [];
  if (movedSlot) {
    updates.push(`moved from ${from.slotLabel} to ${to.slotLabel}`);
  }
  if (changedRoom) {
    updates.push(`room ${roomLabel(resMap, to.room)}`);
  }
  if (changedFac) {
    updates.push(`by Prof. ${to.faculty}`);
  }

  const when = movedSlot ? '' : ` (${to.slotLabel})`;
  const prefix = change.wasRepair ? '[Updated] ' : '';
  return `${prefix}${classGroup} ${subject}${when}: ${updates.join(', ')}.`;
}

/**
 * Generates a short notice string for either the latest disruption or all active changes.
 */
export function generateStudentNotice(dataset, solveResult, mode = 'latest') {
  const resMap = getResourceMap(dataset);
  const changes = mode === 'all' ? solveResult.changesFromBase : solveResult.changesFromPrev;
  const unresolved = solveResult.unresolvedSessions || [];

  if (!changes.length && !unresolved.length) {
    return 'All classes are running as per today’s original timetable. No changes.';
  }

  const lines = [];
  if (mode === 'all') {
    lines.push('📢 *Timetable Update (Today)*');
  } else {
    lines.push('📢 *Class Update*');
  }

  for (const ch of changes) {
    lines.push(`• ${formatChangeLine(ch, resMap)}`);
  }

  for (const u of unresolved) {
    lines.push(
      `• ⚠️ ${u.classGroup} ${u.subject} (${u.slotLabel}): ON HOLD — no free ${
        u.isLab ? 'lab' : 'room/faculty'
      } currently available. Await coordinator update.`
    );
  }

  lines.push('— Timetable Coordinator');
  return lines.join('\n');
}
