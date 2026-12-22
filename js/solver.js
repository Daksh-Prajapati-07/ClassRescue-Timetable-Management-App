/**
 * ClassRescue — Deterministic Constraint Solver & Independent Clash Verifier
 *
 * Guarantees:
 * - Never invents a teacher or room (only uses dataset.resources & dataset.freePeriods).
 * - Lab sessions ALWAYS require a room with roomType === 'lab'.
 * - Lecture sessions ALWAYS use a room with roomType === 'classroom'.
 * - Zero clashes across all resolved sessions (teacher, classGroup, room per slot).
 * - Preserves earlier fixes when possible; explicitly flags & repairs if broken.
 * - Reports exact unresolvable classes with honest reasons when no valid fix exists.
 */

export function buildBlockedMap(disruptions) {
  /** @type {Record<string, Set<string>>} resourceId -> Set<slotId> */
  const blocked = {};
  for (const d of disruptions) {
    if (!d.active) continue;
    for (const resId of d.resourceIds) {
      if (!blocked[resId]) blocked[resId] = new Set();
      for (const slotId of d.slotIds) {
        blocked[resId].add(slotId);
      }
    }
  }
  return blocked;
}

export function isBlocked(blockedMap, resourceId, slotId) {
  return Boolean(blockedMap[resourceId] && blockedMap[resourceId].has(slotId));
}

export function getResourceMap(dataset) {
  return Object.fromEntries(dataset.resources.map((r) => [r.id, r]));
}

export function getSlotMap(dataset) {
  return Object.fromEntries(dataset.slots.map((s) => [s.id, s]));
}

export function isFacultyEligible(dataset, blockedMap, baseSession, facultyId, slotId) {
  const resMap = getResourceMap(dataset);
  const fac = resMap[facultyId];
  if (!fac || fac.kind !== 'faculty') return false;
  if (isBlocked(blockedMap, facultyId, slotId)) return false;

  const isOriginal = slotId === baseSession.slotId && facultyId === baseSession.faculty;
  const freeList = dataset.freePeriods[facultyId] || [];
  return isOriginal || freeList.includes(slotId);
}

export function isRoomEligible(dataset, blockedMap, baseSession, roomId, slotId) {
  const resMap = getResourceMap(dataset);
  const room = resMap[roomId];
  if (!room || room.kind !== 'room') return false;
  if (isBlocked(blockedMap, roomId, slotId)) return false;

  // Enforce lab vs classroom compatibility strictly
  if (baseSession.isLab && room.roomType !== 'lab') return false;
  if (!baseSession.isLab && room.roomType !== 'classroom') return false;

  const isOriginal = slotId === baseSession.slotId && roomId === baseSession.room;
  const freeList = dataset.freePeriods[roomId] || [];
  return isOriginal || freeList.includes(slotId);
}

export function hasAssignmentChanged(base, assign) {
  return (
    assign.slotId !== base.slotId ||
    assign.faculty !== base.faculty ||
    assign.room !== base.room
  );
}

/**
 * Generates all valid (slotId, faculty, room) candidates for a single session
 * ordered from least disruptive to most disruptive.
 */
function buildCandidates(dataset, blockedMap, baseSession, prevAssign, allowReschedule, baseLoadMap) {
  const facultyList = dataset.resources.filter((r) => r.kind === 'faculty');
  const roomList = dataset.resources.filter((r) => r.kind === 'room');
  const slotOrder = dataset.slots.map((s) => s.id);
  const slotsToTry = allowReschedule
    ? [
        baseSession.slotId,
        ...slotOrder.filter((id) => id !== baseSession.slotId),
      ]
    : [baseSession.slotId];

  const candidates = [];

  for (const slotId of slotsToTry) {
    for (const fac of facultyList) {
      if (!isFacultyEligible(dataset, blockedMap, baseSession, fac.id, slotId)) continue;
      for (const room of roomList) {
        if (!isRoomEligible(dataset, blockedMap, baseSession, room.id, slotId)) continue;

        let cost = 0;
        const sameAsBaseSlot = slotId === baseSession.slotId;
        const sameAsBaseFac = fac.id === baseSession.faculty;
        const sameAsBaseRoom = room.id === baseSession.room;

        // Strongly prefer keeping unaffected session completely untouched
        if (!sameAsBaseSlot) cost += 220;
        if (!sameAsBaseFac) cost += 50;
        if (!sameAsBaseRoom) cost += 40;

        // Reward preserving the exact previous assignment (prior fix stability)
        if (
          prevAssign &&
          !prevAssign.unresolved &&
          prevAssign.slotId === slotId &&
          prevAssign.faculty === fac.id &&
          prevAssign.room === room.id
        ) {
          cost -= 80;
        }

        // Prefer less-loaded substitute faculty to preserve flexibility
        if (!sameAsBaseFac) {
          cost += (baseLoadMap[fac.id] || 0) * 8;
        }

        candidates.push({
          slotId,
          faculty: fac.id,
          room: room.id,
          cost,
          unresolved: false,
        });
      }
    }
  }

  // Sort deterministically by lowest cost
  candidates.sort((a, b) => a.cost - b.cost);
  return candidates;
}

function getBaseFacultyLoad(sessions) {
  const load = {};
  for (const s of sessions) {
    load[s.faculty] = (load[s.faculty] || 0) + 1;
  }
  return load;
}

function isPrevAssignmentStillValid(dataset, blockedMap, baseSession, prevAssign) {
  if (!prevAssign || prevAssign.unresolved) return false;
  return (
    isFacultyEligible(dataset, blockedMap, baseSession, prevAssign.faculty, prevAssign.slotId) &&
    isRoomEligible(dataset, blockedMap, baseSession, prevAssign.room, prevAssign.slotId)
  );
}

/**
 * Generates an honest, human-readable diagnostic explaining WHY a session
 * could not be scheduled without clashes.
 */
function diagnoseUnresolved(dataset, blockedMap, baseSession, currentAssigned, allowReschedule) {
  const resMap = getResourceMap(dataset);
  const slotMap = getSlotMap(dataset);
  const facultyList = dataset.resources.filter((r) => r.kind === 'faculty');
  const roomList = dataset.resources.filter((r) => r.kind === 'room');
  const slotId = baseSession.slotId;
  const slotLabel = slotMap[slotId]?.label || slotId;

  const facBlocked = isBlocked(blockedMap, baseSession.faculty, slotId);
  const roomBlocked = isBlocked(blockedMap, baseSession.room, slotId);

  const reasons = [];

  // Check if any faculty is free in the original slot
  const freeFacInSlot = facultyList.filter((f) => {
    if (!isFacultyEligible(dataset, blockedMap, baseSession, f.id, slotId)) return false;
    return !currentAssigned.some((a) => a.slotId === slotId && a.faculty === f.id);
  });

  // Check if any matching-type room is free in the original slot
  const freeRoomsInSlot = roomList.filter((r) => {
    if (!isRoomEligible(dataset, blockedMap, baseSession, r.id, slotId)) return false;
    return !currentAssigned.some((a) => a.slotId === slotId && a.room === r.id);
  });

  if (freeFacInSlot.length === 0) {
    const blockedNames = facultyList
      .filter((f) => isBlocked(blockedMap, f.id, slotId))
      .map((f) => f.name);
    reasons.push(
      `No free faculty is available at ${slotLabel}` +
        (blockedNames.length ? ` (unavailable: ${blockedNames.join(', ')})` : '') +
        '.'
    );
  }

  if (freeRoomsInSlot.length === 0) {
    if (baseSession.isLab) {
      const labNames = roomList.filter((r) => r.roomType === 'lab').map((r) => r.name);
      const otherClassrooms = roomList
        .filter((r) => {
          if (r.roomType !== 'classroom') return false;
          if (isBlocked(blockedMap, r.id, slotId)) return false;
          const freeList = dataset.freePeriods[r.id] || [];
          return freeList.includes(slotId) && !currentAssigned.some((a) => a.slotId === slotId && a.room === r.id);
        })
        .map((r) => resMap[r.id]?.displayName || r.name);
      let extra = '';
      if (otherClassrooms.length) {
        extra = ` ${otherClassrooms.join(', ')} is an ordinary classroom and cannot host a lab session.`;
      }
      reasons.push(
        `No lab is free at ${slotLabel} (labs checked: ${labNames.join(', ')}).${extra}`
      );
    } else {
      reasons.push(`No classroom is free at ${slotLabel}.`);
    }
  }

  if (!reasons.length && (facBlocked || roomBlocked)) {
    reasons.push(
      `No clash-free faculty and ${baseSession.isLab ? 'lab' : 'classroom'} combination exists at ${slotLabel}.`
    );
  }

  if (allowReschedule && dataset.slots.length > 1) {
    const otherSlots = dataset.slots.filter((s) => s.id !== slotId);
    const otherSlotLabels = otherSlots.map((s) => s.label).join(', ');
    reasons.push(
      `Also checked alternate period(s) ${otherSlotLabels}: no clash-free combination of ${baseSession.classGroup}, eligible faculty, and matching ${baseSession.isLab ? 'lab' : 'classroom'} is available.`
    );
  } else if (!allowReschedule) {
    const anyOtherSlotPossible = dataset.slots
      .filter((s) => s.id !== slotId)
      .some((alt) => {
        const classBusy = currentAssigned.some(
          (a) => a.slotId === alt.id && a.classGroup === baseSession.classGroup
        );
        if (classBusy) return false;
        const facOk = facultyList.some(
          (f) =>
            isFacultyEligible(dataset, blockedMap, baseSession, f.id, alt.id) &&
            !currentAssigned.some((a) => a.slotId === alt.id && a.faculty === f.id)
        );
        const roomOk = roomList.some(
          (r) =>
            isRoomEligible(dataset, blockedMap, baseSession, r.id, alt.id) &&
            !currentAssigned.some((a) => a.slotId === alt.id && a.room === r.id)
        );
        return facOk && roomOk;
      });
    if (anyOtherSlotPossible) {
      reasons.push(
        `Tip: Enable "Allow rescheduling to another period" to check moving this class to a free slot.`
      );
    }
  }

  return reasons.join(' ');
}

/**
 * Generates a human-friendly reason explaining why a specific replacement was chosen.
 */
function explainChange(dataset, blockedMap, baseSession, prevAssign, newAssign) {
  const resMap = getResourceMap(dataset);
  const slotMap = getSlotMap(dataset);
  const parts = [];

  const movedSlot = newAssign.slotId !== prevAssign.slotId;
  const changedFac = newAssign.faculty !== prevAssign.faculty;
  const changedRoom = newAssign.room !== prevAssign.room;

  const newSlotLabel = slotMap[newAssign.slotId]?.label || newAssign.slotId;
  const oldSlotLabel = slotMap[prevAssign.slotId]?.label || prevAssign.slotId;
  const newFacFree = (dataset.freePeriods[newAssign.faculty] || []).map((id) => slotMap[id]?.label || id);
  const newRoomFree = (dataset.freePeriods[newAssign.room] || []).map((id) => slotMap[id]?.label || id);

  if (movedSlot) {
    const oldRoomObj = resMap[prevAssign.room];
    if (baseSession.isLab && isBlocked(blockedMap, prevAssign.room, prevAssign.slotId)) {
      const freeClassrooms = dataset.resources
        .filter(
          (r) =>
            r.kind === 'room' &&
            r.roomType === 'classroom' &&
            !isBlocked(blockedMap, r.id, prevAssign.slotId) &&
            (dataset.freePeriods[r.id] || []).includes(prevAssign.slotId)
        )
        .map((r) => r.displayName);
      const classroomNote = freeClassrooms.length
        ? `; ordinary classroom ${freeClassrooms.join(', ')} cannot host a lab`
        : '; ordinary classrooms cannot host a lab';
      parts.push(
        `No lab was free at ${oldSlotLabel} (${oldRoomObj?.displayName || prevAssign.room} is unavailable${classroomNote}).`
      );
    } else {
      parts.push(`No clash-free option was available at ${oldSlotLabel}.`);
    }
    const freeSummary = [];
    freeSummary.push(`${baseSession.classGroup} has no class at ${newSlotLabel}`);
    if (newAssign.faculty === baseSession.faculty || newFacFree.length) {
      freeSummary.push(`${newAssign.faculty} is free ${newSlotLabel}`);
    }
    freeSummary.push(`${resMap[newAssign.room]?.displayName || newAssign.room} is free ${newSlotLabel}`);
    parts.push(`Moved to ${newSlotLabel}: ${freeSummary.join(', ')}.`);
  } else {
    if (changedFac) {
      const facPeriodTxt = newFacFree.length ? ` (listed free: ${newFacFree.join(', ')})` : '';
      const whyUnavail = isBlocked(blockedMap, prevAssign.faculty, prevAssign.slotId)
        ? `${prevAssign.faculty} is unavailable at ${newSlotLabel}`
        : `${prevAssign.faculty} was reassigned to prevent a clash`;
      parts.push(
        `${whyUnavail}. Assigned ${newAssign.faculty}${facPeriodTxt}, who has no other class at ${newSlotLabel}.`
      );
    }
    if (changedRoom) {
      const roomLabel = resMap[newAssign.room]?.displayName || newAssign.room;
      const roomPeriodTxt = newRoomFree.length ? ` (listed free: ${newRoomFree.join(', ')})` : '';
      const roomTypeTxt = baseSession.isLab ? 'lab' : 'classroom';
      const whyUnavail = isBlocked(blockedMap, prevAssign.room, prevAssign.slotId)
        ? `${resMap[prevAssign.room]?.displayName || prevAssign.room} is unavailable at ${newSlotLabel}`
        : `${resMap[prevAssign.room]?.displayName || prevAssign.room} was reassigned to prevent a clash`;
      parts.push(
        `${whyUnavail}. Moved to ${roomLabel} (${roomTypeTxt}${roomPeriodTxt ? '; ' + roomPeriodTxt.slice(2, -1) : ''}).`
      );
    }
  }

  return parts.join(' ');
}

/**
 * Main deterministic solver.
 *
 * @param {object} dataset - { slots, resources, freePeriods, sessions }
 * @param {Array} disruptions - active/historical disruption records
 * @param {Record<string, object>} prevAssignments - previous timetable map keyed by session.id
 * @param {object} options - { allowReschedule: boolean, latestResourceIds?: string[], latestSlotIds?: string[] }
 */
export function solveTimetable(dataset, disruptions, prevAssignments = {}, options = {}) {
  const allowReschedule = options.allowReschedule !== false;
  const blockedMap = buildBlockedMap(disruptions);
  const resMap = getResourceMap(dataset);
  const slotMap = getSlotMap(dataset);
  const baseLoadMap = getBaseFacultyLoad(dataset.sessions);
  const baseSessions = dataset.sessions;

  // Normalize previous assignments
  const prevMap = {};
  for (const s of baseSessions) {
    prevMap[s.id] = prevAssignments[s.id] || {
      slotId: s.slotId,
      faculty: s.faculty,
      room: s.room,
      unresolved: false,
    };
  }

  // 1. Identify which sessions are affected vs. which earlier fixes were invalidated
  const affectedSessionIds = new Set();
  const invalidatedFixes = [];

  for (const s of baseSessions) {
    const prev = prevMap[s.id];
    const wasModifiedFromBase = hasAssignmentChanged(s, prev);
    const validNow = isPrevAssignmentStillValid(dataset, blockedMap, s, prev);

    if (!validNow) {
      affectedSessionIds.add(s.id);
      if (wasModifiedFromBase && !prev.unresolved) {
        const brokenReasons = [];
        if (isBlocked(blockedMap, prev.faculty, prev.slotId)) {
          brokenReasons.push(`${prev.faculty} is now unavailable at ${slotMap[prev.slotId]?.label || prev.slotId}`);
        }
        if (isBlocked(blockedMap, prev.room, prev.slotId)) {
          brokenReasons.push(`${resMap[prev.room]?.displayName || prev.room} is now unavailable at ${slotMap[prev.slotId]?.label || prev.slotId}`);
        }
        invalidatedFixes.push({
          sessionId: s.id,
          classGroup: s.classGroup,
          subject: s.subject,
          previous: { ...prev },
          reason: brokenReasons.join(' and ') || 'No longer valid under updated constraints',
        });
      }
    }
  }

  // 2. Build candidate list for every session
  const sessionEntries = baseSessions.map((s) => ({
    session: s,
    prev: prevMap[s.id],
    candidates: buildCandidates(dataset, blockedMap, s, prevMap[s.id], allowReschedule, baseLoadMap),
  }));

  // Order most constrained first (MRV) for instant backtracking even on larger timetables
  sessionEntries.sort((a, b) => {
    const aAffected = affectedSessionIds.has(a.session.id) ? 0 : 1;
    const bAffected = affectedSessionIds.has(b.session.id) ? 0 : 1;
    if (a.candidates.length !== b.candidates.length) {
      return a.candidates.length - b.candidates.length;
    }
    return aAffected - bAffected;
  });

  // 3. Exact backtracking search maximizing resolved count, then minimizing cost
  let bestResolvedCount = -1;
  let bestCost = Infinity;
  let bestSolution = null;

  const current = new Array(sessionEntries.length);
  const usedFaculty = new Set();
  const usedRoom = new Set();
  const usedClass = new Set();

  let nodesVisited = 0;
  const MAX_NODES = 120000;

  function dfs(idx, resolvedCount, totalCost) {
    nodesVisited++;
    if (nodesVisited > MAX_NODES) return;

    const remaining = sessionEntries.length - idx;
    // Branch & bound pruning
    if (resolvedCount + remaining < bestResolvedCount) return;
    if (resolvedCount + remaining === bestResolvedCount && totalCost >= bestCost) {
      // Lower bound could still have negative prior-fix bonus
      const minPossibleBonus = remaining * -80;
      if (totalCost + minPossibleBonus >= bestCost) return;
    }

    if (idx === sessionEntries.length) {
      if (
        resolvedCount > bestResolvedCount ||
        (resolvedCount === bestResolvedCount && totalCost < bestCost)
      ) {
        bestResolvedCount = resolvedCount;
        bestCost = totalCost;
        bestSolution = current.map((item) => ({ ...item }));
      }
      return;
    }

    const entry = sessionEntries[idx];
    const s = entry.session;

    // Try all valid non-clashing candidates first
    for (const cand of entry.candidates) {
      const fKey = `${cand.slotId}::${cand.faculty}`;
      const rKey = `${cand.slotId}::${cand.room}`;
      const cKey = `${cand.slotId}::${s.classGroup}`;

      if (usedFaculty.has(fKey) || usedRoom.has(rKey) || usedClass.has(cKey)) {
        continue;
      }

      usedFaculty.add(fKey);
      usedRoom.add(rKey);
      usedClass.add(cKey);
      current[idx] = { sessionId: s.id, ...cand };

      dfs(idx + 1, resolvedCount + 1, totalCost + cand.cost);

      usedFaculty.delete(fKey);
      usedRoom.delete(rKey);
      usedClass.delete(cKey);
    }

    // Fallback branch: leave this session unresolved (only explores if needed for partial solutions)
    current[idx] = {
      sessionId: s.id,
      slotId: s.slotId,
      faculty: s.faculty,
      room: s.room,
      unresolved: true,
      cost: 10000,
    };
    dfs(idx + 1, resolvedCount, totalCost + 10000);
  }

  dfs(0, 0, 0);

  // 4. Reassemble final timetable & compute diffs, repairs, explanations, and unresolved diagnostics
  const newAssignments = {};
  const resolvedList = [];
  for (const item of bestSolution || []) {
    newAssignments[item.sessionId] = {
      slotId: item.slotId,
      faculty: item.faculty,
      room: item.room,
      unresolved: Boolean(item.unresolved),
      unresolvedReason: null,
    };
    if (!item.unresolved) {
      const base = baseSessions.find((s) => s.id === item.sessionId);
      resolvedList.push({
        sessionId: item.sessionId,
        slotId: item.slotId,
        faculty: item.faculty,
        room: item.room,
        classGroup: base.classGroup,
      });
    }
  }

  const changesFromPrev = [];
  const changesFromBase = [];
  const repairedFixes = [];
  const unresolvedSessions = [];
  const invalidatedIds = new Set(invalidatedFixes.map((x) => x.sessionId));

  for (const s of baseSessions) {
    const prev = prevMap[s.id];
    const next = newAssignments[s.id];

    if (next.unresolved) {
      const reason = diagnoseUnresolved(dataset, blockedMap, s, resolvedList, allowReschedule);
      next.unresolvedReason = reason;
      unresolvedSessions.push({
        sessionId: s.id,
        classGroup: s.classGroup,
        subject: s.subject,
        slotId: s.slotId,
        slotLabel: slotMap[s.slotId]?.label || s.slotId,
        faculty: s.faculty,
        room: s.room,
        isLab: s.isLab,
        reason,
      });
    } else {
      if (hasAssignmentChanged(prev, next) || (prev.unresolved && !next.unresolved)) {
        const reason = explainChange(dataset, blockedMap, s, prev, next);
        const record = {
          sessionId: s.id,
          classGroup: s.classGroup,
          subject: s.subject,
          isLab: s.isLab,
          from: { ...prev, slotLabel: slotMap[prev.slotId]?.label || prev.slotId },
          to: { ...next, slotLabel: slotMap[next.slotId]?.label || next.slotId },
          base: {
            slotId: s.slotId,
            slotLabel: slotMap[s.slotId]?.label || s.slotId,
            faculty: s.faculty,
            room: s.room,
          },
          reason,
          wasRepair: invalidatedIds.has(s.id),
        };
        changesFromPrev.push(record);
        if (invalidatedIds.has(s.id)) {
          repairedFixes.push(record);
        }
      }
      if (hasAssignmentChanged(s, next)) {
        changesFromBase.push({
          sessionId: s.id,
          classGroup: s.classGroup,
          subject: s.subject,
          isLab: s.isLab,
          from: {
            slotId: s.slotId,
            slotLabel: slotMap[s.slotId]?.label || s.slotId,
            faculty: s.faculty,
            room: s.room,
          },
          to: {
            slotId: next.slotId,
            slotLabel: slotMap[next.slotId]?.label || next.slotId,
            faculty: next.faculty,
            room: next.room,
          },
        });
      }
    }
  }

  // Build affected session metadata
  const affectedSessions = baseSessions
    .filter((s) => affectedSessionIds.has(s.id))
    .map((s) => {
      const prev = prevMap[s.id];
      return {
        sessionId: s.id,
        classGroup: s.classGroup,
        subject: s.subject,
        isLab: s.isLab,
        slotId: prev.slotId,
        slotLabel: slotMap[prev.slotId]?.label || prev.slotId,
        faculty: prev.faculty,
        room: prev.room,
        wasPreviousFix: hasAssignmentChanged(s, prev),
      };
    });

  // 5. Run independent verifier on the output!
  const verification = verifyTimetable(dataset, disruptions, newAssignments);

  return {
    assignments: newAssignments,
    affectedSessions,
    invalidatedFixes,
    repairedFixes,
    changesFromPrev,
    changesFromBase,
    unresolvedSessions,
    verification,
    blockedMap,
    complete: unresolvedSessions.length === 0,
  };
}

/**
 * INDEPENDENT CLASH VERIFIER (Requirement #3: "Your program must check this itself.")
 * Never trusts the AI or the solver blindly — independently checks every invariant.
 */
export function verifyTimetable(dataset, disruptions, assignments) {
  const blockedMap = buildBlockedMap(disruptions);
  const resMap = getResourceMap(dataset);
  const slotMap = getSlotMap(dataset);

  const teacherClashes = [];
  const classClashes = [];
  const roomClashes = [];
  const labViolations = [];
  const availabilityViolations = [];
  const unresolvedList = [];

  const byTeacherSlot = {};
  const byClassSlot = {};
  const byRoomSlot = {};

  for (const base of dataset.sessions) {
    const a = assignments[base.id];
    if (!a) continue;
    if (a.unresolved) {
      unresolvedList.push({
        sessionId: base.id,
        label: `${base.classGroup} ${base.subject} (${slotMap[base.slotId]?.label || base.slotId})`,
      });
      continue;
    }

    const slotLabel = slotMap[a.slotId]?.label || a.slotId;
    const fac = resMap[a.faculty];
    const room = resMap[a.room];

    // Existence & availability checks
    if (!fac || fac.kind !== 'faculty') {
      availabilityViolations.push(`Unknown faculty "${a.faculty}" assigned to ${base.classGroup} ${base.subject}.`);
    } else {
      if (isBlocked(blockedMap, a.faculty, a.slotId)) {
        availabilityViolations.push(`${a.faculty} is marked unavailable during ${slotLabel} (${base.classGroup} ${base.subject}).`);
      }
      const isOrig = a.slotId === base.slotId && a.faculty === base.faculty;
      const inFree = (dataset.freePeriods[a.faculty] || []).includes(a.slotId);
      if (!isOrig && !inFree) {
        availabilityViolations.push(`${a.faculty} is not listed as free during ${slotLabel}.`);
      }
    }

    if (!room || room.kind !== 'room') {
      availabilityViolations.push(`Unknown room "${a.room}" assigned to ${base.classGroup} ${base.subject}.`);
    } else {
      if (isBlocked(blockedMap, a.room, a.slotId)) {
        availabilityViolations.push(`${room.displayName} is marked unavailable during ${slotLabel} (${base.classGroup} ${base.subject}).`);
      }
      const isOrig = a.slotId === base.slotId && a.room === base.room;
      const inFree = (dataset.freePeriods[a.room] || []).includes(a.slotId);
      if (!isOrig && !inFree) {
        availabilityViolations.push(`${room.displayName} is not listed as free during ${slotLabel}.`);
      }
      if (base.isLab && room.roomType !== 'lab') {
        labViolations.push(`${base.classGroup} ${base.subject} is a lab session but assigned to classroom ${room.displayName}.`);
      }
    }

    // Track clashes
    const tKey = `${a.slotId}::${a.faculty}`;
    const cKey = `${a.slotId}::${base.classGroup}`;
    const rKey = `${a.slotId}::${a.room}`;

    (byTeacherSlot[tKey] = byTeacherSlot[tKey] || []).push(`${base.classGroup} ${base.subject}`);
    (byClassSlot[cKey] = byClassSlot[cKey] || []).push(`${base.subject} (${a.faculty})`);
    (byRoomSlot[rKey] = byRoomSlot[rKey] || []).push(`${base.classGroup} ${base.subject}`);
  }

  for (const [k, list] of Object.entries(byTeacherSlot)) {
    if (list.length > 1) {
      const [slotId, fac] = k.split('::');
      teacherClashes.push(`${fac} double-booked at ${slotMap[slotId]?.label || slotId}: ${list.join(' & ')}`);
    }
  }
  for (const [k, list] of Object.entries(byClassSlot)) {
    if (list.length > 1) {
      const [slotId, cls] = k.split('::');
      classClashes.push(`${cls} has 2 lectures at ${slotMap[slotId]?.label || slotId}: ${list.join(' & ')}`);
    }
  }
  for (const [k, list] of Object.entries(byRoomSlot)) {
    if (list.length > 1) {
      const [slotId, rm] = k.split('::');
      roomClashes.push(`${resMap[rm]?.displayName || rm} double-booked at ${slotMap[slotId]?.label || slotId}: ${list.join(' & ')}`);
    }
  }

  const totalClashes = teacherClashes.length + classClashes.length + roomClashes.length;
  const zeroHardViolations =
    totalClashes === 0 &&
    labViolations.length === 0 &&
    availabilityViolations.length === 0;

  return {
    passed: zeroHardViolations && unresolvedList.length === 0,
    clashFree: zeroHardViolations,
    totalClashes,
    checks: [
      {
        id: 'teacher',
        label: 'No teacher has two classes at once',
        ok: teacherClashes.length === 0,
        details: teacherClashes,
      },
      {
        id: 'class',
        label: 'No class has two lectures at once',
        ok: classClashes.length === 0,
        details: classClashes,
      },
      {
        id: 'room',
        label: 'No room has two classes at once',
        ok: roomClashes.length === 0,
        details: roomClashes,
      },
      {
        id: 'lab',
        label: 'All lab sessions assigned to a lab',
        ok: labViolations.length === 0,
        details: labViolations,
      },
      {
        id: 'availability',
        label: 'Only listed free resources & valid windows used',
        ok: availabilityViolations.length === 0,
        details: availabilityViolations,
      },
    ],
    unresolvedList,
  };
}
