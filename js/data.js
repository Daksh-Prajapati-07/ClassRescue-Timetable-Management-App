/**
 * ClassRescue — Exact sample dataset from AIgnite 2026 Problem Statement PDF
 * (ACES, Department of Computer Engineering, JSPM's RSCOE, Pune)
 *
 * A teacher or room is free only during the periods listed in DEFAULT_FREE_PERIODS.
 */

export const DEFAULT_SLOTS = [
  { id: '10-11', label: '10–11', start: 10, end: 11, short: '10:00 – 11:00' },
  { id: '11-12', label: '11–12', start: 11, end: 12, short: '11:00 – 12:00' },
  { id: '12-1',  label: '12–1',  start: 12, end: 13, short: '12:00 – 1:00'  },
];

export const DEFAULT_RESOURCES = [
  // Faculty (8)
  { id: 'Patil',    name: 'Patil',    displayName: 'Prof. Patil',    kind: 'faculty', aliases: ['patil', 'patil sir'] },
  { id: 'Kulkarni', name: 'Kulkarni', displayName: 'Prof. Kulkarni', kind: 'faculty', aliases: ['kulkarni', 'kulkarni sir', 'kulkarni mam'] },
  { id: 'Joshi',    name: 'Joshi',    displayName: 'Prof. Joshi',    kind: 'faculty', aliases: ['joshi', 'joshi sir', 'joshi mam'] },
  { id: 'Deshmukh', name: 'Deshmukh', displayName: 'Prof. Deshmukh', kind: 'faculty', aliases: ['deshmukh', 'deshmukh sir', 'deshmukh mam'] },
  { id: 'Sawant',   name: 'Sawant',   displayName: 'Prof. Sawant',   kind: 'faculty', aliases: ['sawant', 'sawant sir', 'sawant mam'] },
  { id: 'Naik',     name: 'Naik',     displayName: 'Prof. Naik',     kind: 'faculty', aliases: ['naik', 'naik sir', 'naik mam'] },
  { id: 'Shinde',   name: 'Shinde',   displayName: 'Prof. Shinde',   kind: 'faculty', aliases: ['shinde', 'shinde sir', 'shinde mam'] },
  { id: 'Bhosale',  name: 'Bhosale',  displayName: 'Prof. Bhosale',  kind: 'faculty', aliases: ['bhosale', 'bhosale sir', 'bhosale mam'] },

  // Classrooms
  { id: '301', name: '301', displayName: 'Room 301', kind: 'room', roomType: 'classroom', aliases: ['301', 'room 301', 'rm 301', 'cr 301'] },
  { id: '302', name: '302', displayName: 'Room 302', kind: 'room', roomType: 'classroom', aliases: ['302', 'room 302', 'rm 302', 'cr 302'] },
  { id: '303', name: '303', displayName: 'Room 303', kind: 'room', roomType: 'classroom', aliases: ['303', 'room 303', 'rm 303', 'cr 303'] },

  // Labs
  { id: 'Lab 1', name: 'Lab 1', displayName: 'Lab 1', kind: 'room', roomType: 'lab', aliases: ['lab 1', 'lab1', 'lab-1', 'computer lab 1', 'comp lab 1'] },
  { id: 'Lab 2', name: 'Lab 2', displayName: 'Lab 2', kind: 'room', roomType: 'lab', aliases: ['lab 2', 'lab2', 'lab-2', 'computer lab 2', 'comp lab 2'] },
];

/**
 * Free periods table (strictly enforced).
 * Resources not listed here have NO extra free periods.
 */
export const DEFAULT_FREE_PERIODS = {
  'Joshi':    ['10-11', '11-12'],
  'Deshmukh': ['11-12', '12-1'],
  'Kulkarni': ['12-1'],
  'Sawant':   ['11-12', '12-1'],
  'Naik':     ['10-11', '11-12'],
  'Shinde':   ['10-11', '11-12', '12-1'],
  'Bhosale':  ['11-12', '12-1'],
  '303':      ['10-11', '11-12', '12-1'],
  'Lab 1':    ['12-1'],
};

/**
 * Today's timetable (6 lectures across SY-A, SY-B, and SY-C).
 */
export const DEFAULT_SESSIONS = [
  {
    id: 'sess-1',
    slotId: '10-11',
    classGroup: 'SY-A',
    subject: 'DSA',
    faculty: 'Patil',
    room: '301',
    isLab: false,
  },
  {
    id: 'sess-2',
    slotId: '10-11',
    classGroup: 'SY-C',
    subject: 'OS',
    faculty: 'Sawant',
    room: '302',
    isLab: false,
  },
  {
    id: 'sess-3',
    slotId: '11-12',
    classGroup: 'SY-A',
    subject: 'DBMS Lab',
    faculty: 'Kulkarni',
    room: 'Lab 2',
    isLab: true,
  },
  {
    id: 'sess-4',
    slotId: '11-12',
    classGroup: 'SY-B',
    subject: 'DSA',
    faculty: 'Patil',
    room: '302',
    isLab: false,
  },
  {
    id: 'sess-5',
    slotId: '12-1',
    classGroup: 'SY-B',
    subject: 'Maths',
    faculty: 'Joshi',
    room: '302',
    isLab: false,
  },
  {
    id: 'sess-6',
    slotId: '12-1',
    classGroup: 'SY-C',
    subject: 'CN',
    faculty: 'Naik',
    room: '301',
    isLab: false,
  },
];

export function cloneDataset(ds) {
  return {
    slots: ds.slots.map((s) => ({ ...s })),
    resources: ds.resources.map((r) => ({ ...r, aliases: [...(r.aliases || [])] })),
    freePeriods: Object.fromEntries(
      Object.entries(ds.freePeriods).map(([k, v]) => [k, [...v]])
    ),
    sessions: ds.sessions.map((s) => ({ ...s })),
  };
}

export function getDefaultDataset() {
  return cloneDataset({
    slots: DEFAULT_SLOTS,
    resources: DEFAULT_RESOURCES,
    freePeriods: DEFAULT_FREE_PERIODS,
    sessions: DEFAULT_SESSIONS,
  });
}
