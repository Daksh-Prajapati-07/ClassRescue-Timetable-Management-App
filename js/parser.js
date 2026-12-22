/**
 * ClassRescue — Everyday-Language Disruption Parser (Local Smart NLP)
 *
 * Understands flexible phrasing without fixed formats:
 * - "Patil sir is on leave after 11"
 * - "Patil sir won't be there post 11"
 * - "Lab 2 PCs are down today"
 * - "Room 302 is booked for a seminar from 11 to 1"
 * - "Both Lab 1 and Lab 2 are unavailable today"
 * - "Patil is back" (recovery / restore)
 *
 * Asks clarifying questions instead of guessing when:
 * - Who/what is unavailable is missing or unknown
 * - Time period is not specified or ambiguous
 */

function normalizeHour(rawHour, meridiem) {
  let h = parseInt(rawHour, 10);
  if (Number.isNaN(h)) return null;
  const m = (meridiem || '').toLowerCase();
  if (m === 'pm' && h < 12) h += 12;
  if (m === 'am' && h === 12) h = 0;
  // In a typical college 10–1 schedule, hours 1..6 mean 13..18
  if (!m && h >= 1 && h <= 6) h += 12;
  return h;
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function slotsForWindow(slots, startHour, endHour) {
  return slots
    .filter((s) => s.start >= startHour && s.end <= endHour)
    .map((s) => s.id);
}

/**
 * Extract slot IDs from everyday time expressions.
 * Returns { slotIds: string[], label: string, confident: boolean, reason?: string }
 */
export function parseTimeWindow(text, slots) {
  const t = text.toLowerCase();
  const minStart = Math.min(...slots.map((s) => s.start));
  const maxEnd = Math.max(...slots.map((s) => s.end));
  const allIds = slots.map((s) => s.id);

  // 1. Explicit range: "from 11 to 1", "11-12", "11–1", "between 10 and 12", "11am to 1pm"
  const rangeMatch = t.match(
    /(?:from|between)?\s*(\d{1,2})(?::00)?\s*(am|pm)?\s*(?:to|till|until|and|-|–|—)\s*(\d{1,2})(?::00)?\s*(am|pm)?\b/
  );
  if (rangeMatch) {
    const startH = normalizeHour(rangeMatch[1], rangeMatch[2]);
    const endH = normalizeHour(rangeMatch[3], rangeMatch[4]);
    if (
      startH !== null &&
      endH !== null &&
      startH >= 0 &&
      startH <= 23 &&
      endH >= 1 &&
      endH <= 24 &&
      endH > startH
    ) {
      const matched = slotsForWindow(slots, startH, endH);
      if (matched.length) {
        return {
          slotIds: matched,
          label: formatSlotRangeLabel(slots, matched),
          confident: true,
        };
      }
      return {
        slotIds: [],
        label: `${rangeMatch[1]}–${rangeMatch[3]}`,
        confident: false,
        outOfRange: true,
        reason: `The time ${rangeMatch[1]}–${rangeMatch[3]} falls outside today's timetable (${slots[0].label} to ${slots[slots.length - 1].label}).`,
      };
    }
  }

  // 2. Relative "after/post/from X onwards": "after 11", "post 11", "from 11 onwards", "past 11", "starting at 11"
  const afterMatch = t.match(
    /\b(?:after|post|past|onwards\s+from|starting(?:\s+at|\s+from)?|from)\s*(noon|\d{1,2})(?::00)?\s*(am|pm)?(?:\s*onwards|\s*onward|\s*only)?\b/
  );
  if (afterMatch && !/\b(?:today|full|all)\b/.test(afterMatch[1])) {
    const startH = afterMatch[1] === 'noon' ? 12 : normalizeHour(afterMatch[1], afterMatch[2]);
    if (startH !== null) {
      const matched = slotsForWindow(slots, startH, maxEnd);
      if (matched.length) {
        return {
          slotIds: matched,
          label: formatSlotRangeLabel(slots, matched),
          confident: true,
        };
      }
      if (startH >= maxEnd) {
        return {
          slotIds: [],
          label: `after ${afterMatch[1]}`,
          confident: false,
          outOfRange: true,
          reason: `There are no scheduled classes after ${afterMatch[1]} in today's timetable.`,
        };
      }
    }
  }

  // "11 onwards" / "11+ "
  const onwardsMatch = t.match(/\b(\d{1,2})(?::00)?\s*(am|pm)?\s*(?:onwards|onward)\b/);
  if (onwardsMatch) {
    const startH = normalizeHour(onwardsMatch[1], onwardsMatch[2]);
    if (startH !== null) {
      const matched = slotsForWindow(slots, startH, maxEnd);
      if (matched.length) {
        return {
          slotIds: matched,
          label: formatSlotRangeLabel(slots, matched),
          confident: true,
        };
      }
    }
  }

  // 3. Relative "before/till/until/upto X": "before 12", "till 11", "before noon"
  const beforeMatch = t.match(
    /\b(?:before|till|until|up\s*to|upto|by)\s*(noon|\d{1,2})(?::00)?\s*(am|pm)?\b/
  );
  if (beforeMatch) {
    const endH = beforeMatch[1] === 'noon' ? 12 : normalizeHour(beforeMatch[1], beforeMatch[2]);
    if (endH !== null) {
      const matched = slotsForWindow(slots, minStart, endH);
      if (matched.length) {
        return {
          slotIds: matched,
          label: formatSlotRangeLabel(slots, matched),
          confident: true,
        };
      }
    }
  }

  // 4. "at X" / "during X" / "in the X slot"
  const atMatch = t.match(
    /\b(?:at|during|in\s+the)\s*(noon|\d{1,2})(?::00)?\s*(am|pm)?(?:\s*o'?clock|\s*slot|\s*period|\s*lecture)?\b/
  );
  if (atMatch) {
    const h = atMatch[1] === 'noon' ? 12 : normalizeHour(atMatch[1], atMatch[2]);
    if (h !== null) {
      const exact = slots.find((s) => s.start === h);
      if (exact) {
        return { slotIds: [exact.id], label: exact.label, confident: true };
      }
    }
  }

  // 5. Named ordinal slots: first/second/third/last lecture/period/slot
  if (/\b(?:first|1st)\s+(?:period|lecture|class|slot|hour)\b/.test(t)) {
    return { slotIds: [slots[0].id], label: slots[0].label, confident: true };
  }
  if (/\b(?:second|2nd)\s+(?:period|lecture|class|slot|hour)\b/.test(t) && slots[1]) {
    return { slotIds: [slots[1].id], label: slots[1].label, confident: true };
  }
  if (/\b(?:third|3rd|last|final)\s+(?:period|lecture|class|slot|hour)\b/.test(t)) {
    const last = slots[slots.length - 1];
    return { slotIds: [last.id], label: last.label, confident: true };
  }

  // 6. Full-day keywords
  if (
    /\b(?:today|all\s*day|full\s*day|whole\s*day|entire\s*day|for\s+the\s+day|all\s+periods|all\s+lectures|complete\s+day|rest\s+of\s+the\s+day|from\s+morning|for\s+today)\b/.test(
      t
    )
  ) {
    return {
      slotIds: allIds,
      label: `All day (${slots[0].start}–${slots[slots.length - 1].end > 12 ? slots[slots.length - 1].end - 12 : slots[slots.length - 1].end})`,
      confident: true,
    };
  }

  // 7. Ambiguous phrases like "half day", "post lunch", "afternoon", "morning", "later"
  if (/\b(?:post\s*lunch|after\s*lunch|afternoon|after\s*break)\b/.test(t)) {
    const noonSlot = slots.find((s) => s.start >= 12);
    if (noonSlot) {
      return {
        slotIds: [],
        label: 'ambiguous',
        confident: false,
        reason: 'Could you clarify which exact time "post lunch / afternoon" starts from?',
      };
    }
  }
  if (/\b(?:half\s*day|later|soon|sometime|morning|shortly|briefly)\b/.test(t)) {
    return {
      slotIds: [],
      label: 'ambiguous',
      confident: false,
      reason: `Please specify the exact period or start time (e.g., "after 11", "11–12", or "all day").`,
    };
  }

  // 8. No time specified at all
  return {
    slotIds: [],
    label: 'unspecified',
    confident: false,
    reason: 'No time period was specified.',
  };
}

export function formatSlotRangeLabel(slots, slotIds) {
  if (!slotIds.length) return 'None';
  if (slotIds.length === slots.length) {
    const first = slots[0].start;
    const lastEnd = slots[slots.length - 1].end;
    const lastTxt = lastEnd > 12 ? lastEnd - 12 : lastEnd;
    return `All day (${first}–${lastTxt})`;
  }
  const matched = slots.filter((s) => slotIds.includes(s.id));
  if (matched.length === 1) return matched[0].label;

  // Check if contiguous
  let contiguous = true;
  for (let i = 1; i < matched.length; i++) {
    if (matched[i].start !== matched[i - 1].end) {
      contiguous = false;
      break;
    }
  }
  if (contiguous) {
    const s = matched[0].start;
    const e = matched[matched.length - 1].end;
    const eTxt = e > 12 ? e - 12 : e;
    return `${s}–${eTxt}`;
  }
  return matched.map((m) => m.label).join(', ');
}

/**
 * Find resources mentioned in the message (exact alias + fuzzy typo match for faculty).
 */
export function matchResources(text, resources) {
  const lower = text.toLowerCase();
  const matched = new Set();

  // Exact word-boundary matches against id, name, displayName, and aliases
  for (const r of resources) {
    const candidates = new Set([
      r.id.toLowerCase(),
      r.name.toLowerCase(),
      r.displayName.toLowerCase(),
      ...(r.aliases || []).map((a) => a.toLowerCase()),
    ]);
    for (const c of candidates) {
      const pattern = new RegExp(`(?<![a-z0-9])${escapeRegex(c)}(?![a-z0-9])`, 'i');
      if (pattern.test(lower)) {
        matched.add(r.id);
        break;
      }
    }
  }

  // Fuzzy match for slightly misspelled faculty names (length >= 4, distance === 1)
  if (matched.size === 0) {
    const tokens = lower.match(/[a-z]{4,}/g) || [];
    const stopwords = new Set([
      'leave', 'there', 'after', 'today', 'before', 'about', 'class', 'classes',
      'coming', 'absent', 'would', 'wont', 'cant', 'available', 'unavailable',
      'booked', 'needed', 'seminar', 'workshop', 'broken', 'working', 'down',
      'post', 'from', 'until', 'till', 'period', 'lecture', 'room', 'labs',
      'morning', 'lunch', 'afternoon', 'sorry', 'please', 'help', 'back',
    ]);
    for (const tok of tokens) {
      if (stopwords.has(tok)) continue;
      for (const r of resources) {
        if (r.kind !== 'faculty') continue;
        const rn = r.name.toLowerCase();
        if (rn.length >= 4 && levenshtein(tok, rn) === 1) {
          matched.add(r.id);
        }
      }
    }
  }

  // Check for "all labs" / "both labs"
  if (/\b(?:all|both|every)\s+labs?\b/.test(lower)) {
    for (const r of resources) {
      if (r.kind === 'room' && r.roomType === 'lab') matched.add(r.id);
    }
  }

  return Array.from(matched);
}

/**
 * Detect potential unknown faculty/room name so we never silently ignore it.
 */
function detectUnknownEntity(text, resources) {
  const lower = text.toLowerCase();
  const knownIds = resources.map((r) => r.name.toLowerCase());

  // Pattern: "<Name> sir/ma'am/prof"
  const sirMatch = text.match(/\b([A-Z]?[a-z]{3,})\s+(?:sir|ma'?am|mam|miss|madam)\b/i);
  if (sirMatch && !knownIds.includes(sirMatch[1].toLowerCase())) {
    return sirMatch[1];
  }
  const profMatch = text.match(/\b(?:prof\.?|professor|dr\.?|mr\.?|mrs\.?)\s+([A-Za-z]{3,})\b/i);
  if (profMatch && !knownIds.includes(profMatch[1].toLowerCase())) {
    return profMatch[1];
  }
  // Pattern: "Room 305" / "Lab 3"
  const roomMatch = lower.match(/\b(room|rm|lab|laboratory)\s*[-]?\s*(\d{1,3})\b/i);
  if (roomMatch) {
    const label = `${roomMatch[1]} ${roomMatch[2]}`;
    const exists = resources.some(
      (r) =>
        r.name.toLowerCase() === roomMatch[2] ||
        r.name.toLowerCase() === label ||
        (r.aliases || []).includes(label)
    );
    if (!exists) return label.replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return null;
}

function detectIntent(text) {
  const t = text.toLowerCase();
  if (
    /\b(?:is back|are back|returned|came back|fixed now|repaired|working again|now available|free again|cancel leave|cancel disruption|never mind|nevermind)\b/.test(
      t
    )
  ) {
    return 'restore';
  }
  if (
    /\b(?:leave|absent|not coming|won'?t be there|won'?t come|will not be|cannot come|can'?t come|can'?t make|sick|unwell|ill|busy|emergency|out of station|traveling|travelling|unavailable|down|broken|not working|stopped working|crash|crashed|power cut|no power|maintenance|repair|needed for|booked|reserved|exam|seminar|workshop|meeting|event|shifted|occupied|flooded|ac\s+(?:not|broken|down)|projector|pcs?|computers?)\b/.test(
      t
    )
  ) {
    return 'unavailable';
  }
  // Implicit unavailability: "<Resource> <time>" or "no <Resource>"
  if (/\b(?:no|without|missing|off)\b/.test(t)) return 'unavailable';
  return 'unknown';
}

/**
 * Main local NLP parser.
 *
 * Returns one of:
 * - { status: 'ok', action: 'unavailable'|'restore', resourceIds, slotIds, timeLabel, rawText, source: 'local' }
 * - { status: 'clarify', question, options?, hint?, partial?: { resourceIds?, slotIds?, timeLabel? }, rawText, source: 'local' }
 */
export function parseDisruptionLocal(text, dataset) {
  const rawText = (text || '').trim();
  if (!rawText) {
    return {
      status: 'clarify',
      question: 'Please describe what went wrong (for example: "Patil sir is on leave after 11" or "Lab 2 PCs are down today").',
      options: [],
      rawText,
      source: 'local',
    };
  }

  const matchedIds = matchResources(rawText, dataset.resources);
  const timeResult = parseTimeWindow(rawText, dataset.slots);
  const intent = detectIntent(rawText);
  const unknownEntity = matchedIds.length === 0 ? detectUnknownEntity(rawText, dataset.resources) : null;

  const facultyList = dataset.resources.filter((r) => r.kind === 'faculty').map((r) => r.name);
  const roomList = dataset.resources.filter((r) => r.kind === 'room').map((r) => r.displayName);

  // Unknown teacher or room specifically named
  if (unknownEntity) {
    return {
      status: 'clarify',
      question: `I couldn't find "${unknownEntity}" in today's timetable or resource list. Which teacher or room is affected?`,
      hint: `Known faculty: ${facultyList.join(', ')} · Known rooms: ${roomList.join(', ')}`,
      options: [],
      partial: { slotIds: timeResult.slotIds, timeLabel: timeResult.label },
      rawText,
      source: 'local',
    };
  }

  // Handle restore/recovery action
  if (intent === 'restore' && matchedIds.length > 0) {
    const slotIds = timeResult.confident ? timeResult.slotIds : dataset.slots.map((s) => s.id);
    return {
      status: 'ok',
      action: 'restore',
      resourceIds: matchedIds,
      slotIds,
      timeLabel: formatSlotRangeLabel(dataset.slots, slotIds),
      summary: `${matchedIds.join(', ')} marked available again`,
      rawText,
      source: 'local',
    };
  }

  // Case A: Neither resource nor clear intent recognized
  if (matchedIds.length === 0) {
    return {
      status: 'clarify',
      question: 'Who or what is unavailable? Please name a teacher, classroom, or lab — and from what time.',
      hint: `Try mentioning one of: ${facultyList.join(', ')} · ${roomList.join(', ')}`,
      options: dataset.resources.slice(0, 6).map((r) => ({
        label: r.kind === 'faculty' ? `${r.name}` : r.displayName,
        reply: `${r.kind === 'faculty' ? r.name : r.displayName} is unavailable ${timeResult.confident ? timeResult.label : 'after 11'}`,
      })),
      rawText,
      source: 'local',
    };
  }

  // Case B: Out-of-range time
  if (timeResult.outOfRange) {
    return {
      status: 'clarify',
      question: timeResult.reason,
      hint: `Today's periods are: ${dataset.slots.map((s) => s.label).join(', ')}`,
      options: buildTimeQuickOptions(matchedIds, dataset.slots),
      partial: { resourceIds: matchedIds },
      rawText,
      source: 'local',
    };
  }

  // Case C: Entity matched, but time is missing or ambiguous -> ASK instead of guessing!
  if (!timeResult.confident || timeResult.slotIds.length === 0) {
    const resNames = matchedIds
      .map((id) => {
        const r = dataset.resources.find((x) => x.id === id);
        return r ? (r.kind === 'faculty' ? r.name : r.displayName) : id;
      })
      .join(' & ');

    const isAmbig = timeResult.label === 'ambiguous';
    const question = isAmbig
      ? `${timeResult.reason} (for ${resNames})`
      : `From what time is ${resNames} unavailable? Please choose a period below instead of me guessing.`;

    return {
      status: 'clarify',
      question,
      options: buildTimeQuickOptions(matchedIds, dataset.slots),
      partial: { resourceIds: matchedIds },
      rawText,
      source: 'local',
    };
  }

  // Case D: Intent is completely unclear even though a resource + time were mentioned
  if (intent === 'unknown') {
    const resNames = matchedIds.join(' & ');
    return {
      status: 'clarify',
      question: `Just to confirm — is ${resNames} unavailable during ${timeResult.label}, or available again?`,
      options: [
        { label: `Mark ${resNames} unavailable (${timeResult.label})`, reply: `${resNames} is unavailable ${timeResult.label}` },
        { label: `Mark ${resNames} available again`, reply: `${resNames} is back ${timeResult.label}` },
      ],
      partial: { resourceIds: matchedIds, slotIds: timeResult.slotIds },
      rawText,
      source: 'local',
    };
  }

  // Fully parsed!
  const resNames = matchedIds
    .map((id) => {
      const r = dataset.resources.find((x) => x.id === id);
      return r ? (r.kind === 'faculty' ? r.name : r.displayName) : id;
    })
    .join(' & ');

  return {
    status: 'ok',
    action: 'unavailable',
    resourceIds: matchedIds,
    slotIds: timeResult.slotIds,
    timeLabel: timeResult.label,
    summary: `${resNames} unavailable · ${timeResult.label}`,
    rawText,
    source: 'local',
  };
}

function buildTimeQuickOptions(resourceIds, slots) {
  const joined = resourceIds.join(' and ');
  const first = slots[0];
  const opts = [];
  opts.push({
    label: `All day (${slots[0].start}–${slots[slots.length - 1].end > 12 ? slots[slots.length - 1].end - 12 : slots[slots.length - 1].end})`,
    reply: `${joined} unavailable today`,
  });
  for (let i = 1; i < slots.length; i++) {
    opts.push({
      label: `After ${slots[i].start} (${slots[i].start}–${slots[slots.length - 1].end > 12 ? slots[slots.length - 1].end - 12 : slots[slots.length - 1].end})`,
      reply: `${joined} unavailable after ${slots[i].start}`,
    });
  }
  for (const s of slots) {
    if (s.id === first.id && slots.length === 1) continue;
    opts.push({
      label: `Only ${s.label}`,
      reply: `${joined} unavailable ${s.label}`,
    });
  }
  return opts;
}
