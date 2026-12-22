/**
 * ClassRescue — Main Application Controller
 */

import { getDefaultDataset, cloneDataset } from './data.js';
import {
  solveTimetable,
  verifyTimetable,
  buildBlockedMap,
  isBlocked,
  getResourceMap,
  getSlotMap,
  hasAssignmentChanged,
} from './solver.js';
import { parseDisruptionSmart, getAIConfig, saveAIConfig, checkServerAIStatus } from './ai.js';
import { formatSlotRangeLabel } from './parser.js';
import { generateStudentNotice } from './notice.js';

// ---------- Application State ----------
const state = {
  dataset: getDefaultDataset(),
  disruptions: [], // { id, rawText, resourceIds, slotIds, timeLabel, summary, source, active }
  history: [],     // stack of { disruptions, assignments, reports, latestChangedIds }
  reports: [],     // newest first
  assignments: {},
  lastResult: null,
  latestChangedIds: new Set(),
  noticeMode: 'latest',     // 'latest' | 'all'
  allowReschedule: true,
  clarifyPrompt: null,      // { question, hint, options, rawText, source }
  serverStatus: { serverAI: false },
  isBusy: false,
};

function initBaseAssignments() {
  const map = {};
  for (const s of state.dataset.sessions) {
    map[s.id] = {
      slotId: s.slotId,
      faculty: s.faculty,
      room: s.room,
      unresolved: false,
      unresolvedReason: null,
    };
  }
  state.assignments = map;
  state.lastResult = {
    assignments: map,
    affectedSessions: [],
    invalidatedFixes: [],
    repairedFixes: [],
    changesFromPrev: [],
    changesFromBase: [],
    unresolvedSessions: [],
    verification: verifyTimetable(state.dataset, [], map),
    blockedMap: {},
    complete: true,
  };
}

// ---------- Helpers ----------
function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
}

function snapshotHistory() {
  state.history.push({
    disruptions: state.disruptions.map((d) => ({
      ...d,
      resourceIds: [...d.resourceIds],
      slotIds: [...d.slotIds],
    })),
    assignments: Object.fromEntries(
      Object.entries(state.assignments).map(([k, v]) => [k, { ...v }])
    ),
    lastResult: state.lastResult,
    reports: [...state.reports],
    latestChangedIds: new Set(state.latestChangedIds),
  });
}

// ---------- Core Disruption Processing ----------
async function handleSubmitMessage(rawTextOverride) {
  const input = document.getElementById('disruption-input');
  const text = (rawTextOverride !== undefined ? rawTextOverride : input.value).trim();
  if (!text || state.isBusy) return;

  state.isBusy = true;
  updateSubmitButton();
  state.clarifyPrompt = null;

  try {
    const parsed = await parseDisruptionSmart(text, state.dataset, state.serverStatus);

    if (parsed.status === 'clarify') {
      state.clarifyPrompt = parsed;
      renderAll();
      return;
    }

    snapshotHistory();

    if (parsed.action === 'restore') {
      // Remove matching resource/slot blocks from active disruptions
      for (const d of state.disruptions) {
        if (!d.active) continue;
        const overlapRes = d.resourceIds.some((r) => parsed.resourceIds.includes(r));
        const overlapSlot = d.slotIds.some((s) => parsed.slotIds.includes(s));
        if (overlapRes && overlapSlot) {
          d.slotIds = d.slotIds.filter((s) => !parsed.slotIds.includes(s));
          if (d.slotIds.length === 0) d.active = false;
          else d.timeLabel = formatSlotRangeLabel(state.dataset.slots, d.slotIds);
        }
      }
      state.disruptions = state.disruptions.filter((d) => d.active);
    } else {
      state.disruptions.push({
        id: `dis-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        rawText: text,
        resourceIds: parsed.resourceIds,
        slotIds: parsed.slotIds,
        timeLabel: parsed.timeLabel,
        summary: parsed.summary,
        source: parsed.source,
        active: true,
      });
    }

    const result = solveTimetable(state.dataset, state.disruptions, state.assignments, {
      allowReschedule: state.allowReschedule,
    });

    state.assignments = result.assignments;
    state.lastResult = result;
    state.latestChangedIds = new Set([
      ...result.changesFromPrev.map((c) => c.sessionId),
      ...result.unresolvedSessions.map((u) => u.sessionId),
    ]);

    const resMap = getResourceMap(state.dataset);
    const parsedEntities = parsed.resourceIds.map((id) => {
      const r = resMap[id];
      return r ? (r.kind === 'faculty' ? r.name : r.displayName) : id;
    });

    state.reports.unshift({
      id: `rep-${Date.now()}`,
      query: text,
      action: parsed.action,
      source: parsed.source,
      aiFallbackReason: parsed.aiFallbackReason || null,
      parsedEntities,
      timeLabel: parsed.timeLabel,
      affectedSessions: result.affectedSessions,
      invalidatedFixes: result.invalidatedFixes,
      repairedFixes: result.repairedFixes,
      changes: result.changesFromPrev,
      unresolved: result.unresolvedSessions,
      verification: result.verification,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    });

    state.noticeMode = 'latest';
    input.value = '';
    renderAll();

    if (result.unresolvedSessions.length > 0) {
      showToast(`No solution found for ${result.unresolvedSessions.length} class(es)`);
    } else if (result.repairedFixes.length > 0) {
      showToast(`Earlier fix repaired · 0 clashes verified`);
    } else if (result.changesFromPrev.length > 0) {
      showToast(`Timetable updated · ${result.changesFromPrev.length} change(s) · 0 clashes`);
    } else if (parsed.action === 'restore') {
      showToast('Resource restored and timetable recalculated');
    } else {
      showToast('No scheduled classes are affected in that period');
    }
  } finally {
    state.isBusy = false;
    updateSubmitButton();
  }
}

function removeDisruption(disruptionId) {
  snapshotHistory();
  state.disruptions = state.disruptions.filter((d) => d.id !== disruptionId);
  const result = solveTimetable(state.dataset, state.disruptions, state.assignments, {
    allowReschedule: state.allowReschedule,
  });
  state.assignments = result.assignments;
  state.lastResult = result;
  state.latestChangedIds = new Set(result.changesFromPrev.map((c) => c.sessionId));
  renderAll();
  showToast('Disruption removed and timetable re-verified');
}

function undoLast() {
  if (!state.history.length) return;
  const prev = state.history.pop();
  state.disruptions = prev.disruptions;
  state.assignments = prev.assignments;
  state.lastResult = prev.lastResult;
  state.reports = prev.reports;
  state.latestChangedIds = prev.latestChangedIds;
  state.clarifyPrompt = null;
  renderAll();
  showToast('Undid last change');
}

function resetDay() {
  state.disruptions = [];
  state.history = [];
  state.reports = [];
  state.latestChangedIds = new Set();
  state.clarifyPrompt = null;
  initBaseAssignments();
  renderAll();
  showToast('Timetable reset to original schedule');
}

// ---------- Rendering ----------
function updateSubmitButton() {
  const btn = document.getElementById('btn-rescue');
  if (!btn) return;
  btn.disabled = state.isBusy;
  btn.innerHTML = state.isBusy
    ? 'Analyzing…'
    : '<span>Rescue Timetable</span><span aria-hidden="true">→</span>';
}

function renderHeaderStatus() {
  const pill = document.getElementById('clash-pill');
  const undoBtn = document.getElementById('btn-undo');
  const aiBadge = document.getElementById('parser-mode-btn');

  const v = state.lastResult?.verification;
  if (!v) return;

  if (v.unresolvedList.length > 0) {
    pill.className = 'status-pill danger';
    pill.innerHTML = `<span class="pulse-dot"></span>${v.unresolvedList.length} Unresolvable · ${v.totalClashes} Clashes`;
  } else if (v.totalClashes > 0 || !v.clashFree) {
    pill.className = 'status-pill danger';
    pill.innerHTML = `<span class="pulse-dot"></span>Clash Detected`;
  } else if (state.lastResult.changesFromBase.length > 0) {
    pill.className = 'status-pill ok';
    pill.innerHTML = `<span class="pulse-dot"></span>0 Clashes Verified`;
  } else {
    pill.className = 'status-pill ok';
    pill.innerHTML = `<span class="pulse-dot"></span>0 Clashes · Original`;
  }

  undoBtn.disabled = state.history.length === 0;

  const cfg = getAIConfig();
  if (cfg.enabled && cfg.apiKey) {
    aiBadge.innerHTML = '✦ AI: Gemini Active';
  } else if (state.serverStatus.serverAI) {
    aiBadge.innerHTML = '✦ AI: Server Gemini';
  } else {
    aiBadge.innerHTML = '⚙ Parser: Smart Local NLP';
  }
}

function renderKPIs() {
  const el = document.getElementById('kpi-strip');
  const total = state.dataset.sessions.length;
  const changed = state.lastResult?.changesFromBase.length || 0;
  const unresolved = state.lastResult?.unresolvedSessions.length || 0;
  const clashes = state.lastResult?.verification.totalClashes || 0;
  const activeDisruptions = state.disruptions.length;

  el.innerHTML = `
    <div class="kpi-tile">
      <span class="kpi-label">Today's Classes</span>
      <span class="kpi-value">${total}</span>
    </div>
    <div class="kpi-tile">
      <span class="kpi-label">Disruptions</span>
      <span class="kpi-value ${activeDisruptions ? 'warn' : ''}">${activeDisruptions}</span>
    </div>
    <div class="kpi-tile">
      <span class="kpi-label">Classes Updated</span>
      <span class="kpi-value ${changed ? 'warn' : ''}">${changed}</span>
    </div>
    <div class="kpi-tile">
      <span class="kpi-label">Clashes / Unfixed</span>
      <span class="kpi-value ${clashes || unresolved ? 'danger' : 'ok'}">${clashes} / ${unresolved}</span>
    </div>
  `;
}

function renderDisruptionsBar() {
  const bar = document.getElementById('disruptions-bar');
  if (!state.disruptions.length) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  bar.innerHTML = `
    <span class="disruptions-bar-label">Active:</span>
    ${state.disruptions
      .map(
        (d) => `
      <span class="d-chip" title="${esc(d.rawText)}">
        <span>⚠ ${esc(d.summary)}</span>
        <button type="button" data-remove-id="${esc(d.id)}" aria-label="Remove disruption">×</button>
      </span>
    `
      )
      .join('')}
  `;
  bar.querySelectorAll('[data-remove-id]').forEach((btn) => {
    btn.addEventListener('click', () => removeDisruption(btn.dataset.removeId));
  });
}

function renderTimetable() {
  const container = document.getElementById('timetable-container');
  const resMap = getResourceMap(state.dataset);
  const slotMap = getSlotMap(state.dataset);
  const repairedIds = new Set((state.lastResult?.repairedFixes || []).map((r) => r.sessionId));

  const rows = state.dataset.sessions
    .map((base) => {
      const cur = state.assignments[base.id];
      return { base, cur, start: slotMap[cur.slotId]?.start ?? 0 };
    })
    .sort((a, b) => a.start - b.start || a.base.classGroup.localeCompare(b.base.classGroup));

  container.innerHTML = `
    <div class="tt-grid-wrap">
      <table class="tt-table">
        <thead>
          <tr>
            <th>Time</th>
            <th>Class</th>
            <th>Subject</th>
            <th>Faculty</th>
            <th>Room</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          ${rows
            .map(({ base, cur }) => {
              const changed = hasAssignmentChanged(base, cur);
              const slotChanged = cur.slotId !== base.slotId;
              const facChanged = cur.faculty !== base.faculty;
              const roomChanged = cur.room !== base.room;
              const isLatest = state.latestChangedIds.has(base.id);
              const rowClass = cur.unresolved
                ? 'row-unresolved'
                : changed
                ? 'row-changed'
                : '';

              const timeHtml = slotChanged
                ? `<span class="diff-old">${esc(slotMap[base.slotId]?.label)}</span> <span class="diff-arrow">→</span> <span class="diff-new">${esc(slotMap[cur.slotId]?.label)}</span>`
                : esc(slotMap[cur.slotId]?.label);

              const facHtml = facChanged
                ? `<span class="diff-old">${esc(base.faculty)}</span> <span class="diff-arrow">→</span> <span class="diff-new">${esc(cur.faculty)}</span>`
                : esc(cur.faculty);

              const roomHtml = roomChanged
                ? `<span class="diff-old">${esc(resMap[base.room]?.displayName || base.room)}</span> <span class="diff-arrow">→</span> <span class="diff-new">${esc(resMap[cur.room]?.displayName || cur.room)}</span>`
                : esc(resMap[cur.room]?.displayName || cur.room);

              let badge = `<span class="mini-badge" style="background:var(--surface-muted);color:var(--ink-3);">Original</span>`;
              if (cur.unresolved) badge = `<span class="mini-badge unresolved">No Solution</span>`;
              else if (repairedIds.has(base.id)) badge = `<span class="mini-badge repaired">Repaired</span>`;
              else if (slotChanged) badge = `<span class="mini-badge moved">Moved</span>`;
              else if (changed) badge = `<span class="mini-badge changed">Updated</span>`;

              const changeObj = (state.lastResult?.changesFromPrev || []).find(
                (c) => c.sessionId === base.id
              );

              const reasonRow = cur.unresolved
                ? `<tr class="row-unresolved"><td colspan="6" style="padding-top:0;"><div class="session-reason danger">⚠ ${esc(cur.unresolvedReason || 'No free teacher or room available.')}</div></td></tr>`
                : changeObj && isLatest
                ? `<tr class="row-changed"><td colspan="6" style="padding-top:0;"><div class="session-reason">${esc(changeObj.reason)}</div></td></tr>`
                : '';

              return `
                <tr class="${rowClass}">
                  <td class="mono">${timeHtml}</td>
                  <td><strong>${esc(base.classGroup)}</strong></td>
                  <td>${esc(base.subject)} ${base.isLab ? '<span class="mini-badge lab">Lab</span>' : ''}</td>
                  <td>${facHtml}</td>
                  <td>${roomHtml}</td>
                  <td>${badge}</td>
                </tr>
                ${reasonRow}
              `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

function renderResourceMatrix() {
  const container = document.getElementById('matrix-container');
  const blockedMap = buildBlockedMap(state.disruptions);

  // Build map: resourceId::slotId -> session info
  const assignedMap = {};
  for (const base of state.dataset.sessions) {
    const cur = state.assignments[base.id];
    if (!cur || cur.unresolved) continue;
    const changed = hasAssignmentChanged(base, cur);
    assignedMap[`${cur.faculty}::${cur.slotId}`] = {
      label: base.classGroup,
      changed: changed && cur.faculty !== base.faculty,
    };
    assignedMap[`${cur.room}::${cur.slotId}`] = {
      label: base.classGroup,
      changed: changed && cur.room !== base.room,
    };
  }

  const orderedResources = [
    ...state.dataset.resources.filter((r) => r.kind === 'faculty'),
    ...state.dataset.resources.filter((r) => r.kind === 'room'),
  ];

  const rowsHtml = orderedResources
    .map((res) => {
      const cells = state.dataset.slots
        .map((slot) => {
          const blocked = isBlocked(blockedMap, res.id, slot.id);
          const assigned = assignedMap[`${res.id}::${slot.id}`];
          const inFree = (state.dataset.freePeriods[res.id] || []).includes(slot.id);

          let cls = 'na';
          let text = '—';
          if (blocked) {
            cls = 'blocked';
            text = 'Unavailable';
          } else if (assigned) {
            cls = assigned.changed ? 'reassigned' : 'assigned';
            text = assigned.changed ? `↪ ${assigned.label}` : assigned.label;
          } else if (inFree) {
            cls = 'free';
            text = 'Free';
          }
          return `<td><span class="slot-pill ${cls}">${esc(text)}</span></td>`;
        })
        .join('');

      const tag =
        res.kind === 'faculty'
          ? `<span class="res-type-tag">Faculty</span>`
          : res.roomType === 'lab'
          ? `<span class="res-type-tag lab">Lab</span>`
          : `<span class="res-type-tag">Room</span>`;

      return `
        <tr>
          <td>${esc(res.kind === 'faculty' ? res.name : res.displayName)}${tag}</td>
          ${cells}
        </tr>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="tt-grid-wrap">
      <table class="matrix-table">
        <thead>
          <tr>
            <th>Resource</th>
            ${state.dataset.slots.map((s) => `<th class="mono">${esc(s.label)}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>
    </div>
  `;
}

function renderVerifier() {
  const container = document.getElementById('verifier-container');
  const v = state.lastResult?.verification;
  if (!v) return;

  const items = v.checks.map((ch) => {
    const cls = ch.ok ? '' : 'fail';
    const icon = ch.ok ? '✓' : '✕';
    const detail = ch.details?.length
      ? `<span class="verify-detail">${esc(ch.details.join(' · '))}</span>`
      : '';
    return `
      <div class="verify-item ${cls}">
        <span class="verify-icon">${icon}</span>
        <div>
          <span>${esc(ch.label)}</span>
          ${detail}
        </div>
      </div>
    `;
  });

  if (v.unresolvedList.length > 0) {
    items.push(`
      <div class="verify-item warn">
        <span class="verify-icon">!</span>
        <div>
          <span>No invented resources (${v.unresolvedList.length} honestly marked unfixable)</span>
          <span class="verify-detail">${esc(v.unresolvedList.map((u) => u.label).join(', '))}</span>
        </div>
      </div>
    `);
  }

  container.innerHTML = `<div class="verify-grid">${items.join('')}</div>`;
}

function renderClarifyPrompt() {
  const box = document.getElementById('clarify-container');
  const cp = state.clarifyPrompt;
  if (!cp) {
    box.innerHTML = '';
    return;
  }

  const optionsHtml = (cp.options || [])
    .map(
      (opt, idx) =>
        `<button type="button" class="clarify-btn" data-clarify-idx="${idx}">${esc(opt.label)}</button>`
    )
    .join('');

  box.innerHTML = `
    <div class="clarify-box">
      <div class="clarify-title">🤔 Need a quick clarification</div>
      <div>${esc(cp.question)}</div>
      ${cp.hint ? `<div class="clarify-hint">${esc(cp.hint)}</div>` : ''}
      ${optionsHtml ? `<div class="clarify-options">${optionsHtml}</div>` : ''}
    </div>
  `;

  box.querySelectorAll('[data-clarify-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const opt = cp.options[Number(btn.dataset.clarifyIdx)];
      if (opt?.reply) {
        document.getElementById('disruption-input').value = opt.reply;
        handleSubmitMessage(opt.reply);
      }
    });
  });
}

function renderReports() {
  const container = document.getElementById('reports-container');
  const resMap = getResourceMap(state.dataset);

  if (!state.reports.length) {
    container.innerHTML = `
      <div class="report-empty">
        <div class="report-empty-icon">🛡️</div>
        <strong>Ready to rescue today's timetable</strong>
        <p style="margin:4px 0 0;">Type a disruption above to see affected classes, verified fixes, and a ready-to-send notice.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = state.reports
    .map((rep) => {
      const affectedHtml = rep.affectedSessions.length
        ? `<div class="parsed-meta">${rep.affectedSessions
            .map(
              (a) =>
                `<span class="meta-pill">${esc(a.classGroup)} ${esc(a.subject)} · ${esc(a.slotLabel)}${a.wasPreviousFix ? ' (prior fix)' : ''}</span>`
            )
            .join('')}</div>`
        : `<div class="callout ok">No scheduled classes are affected during ${esc(rep.timeLabel)}.</div>`;

      const invalidatedHtml = rep.invalidatedFixes.length
        ? `<div class="callout repair">
            <strong>Earlier fix no longer works — repaired!</strong><br/>
            ${rep.invalidatedFixes
              .map(
                (inv) =>
                  `${esc(inv.classGroup)} ${esc(inv.subject)} previously used <b>${esc(inv.previous.faculty)}</b> in <b>${esc(resMap[inv.previous.room]?.displayName || inv.previous.room)}</b> (${esc(inv.reason)}).`
              )
              .join('<br/>')}
           </div>`
        : '';

      const changesHtml = rep.changes.length
        ? rep.changes
            .map((ch) => {
              const parts = [];
              if (ch.from.slotId !== ch.to.slotId) {
                parts.push(`${ch.from.slotLabel} → ${ch.to.slotLabel}`);
              }
              if (ch.from.faculty !== ch.to.faculty) {
                parts.push(`${ch.from.faculty} → ${ch.to.faculty}`);
              }
              if (ch.from.room !== ch.to.room) {
                parts.push(
                  `${resMap[ch.from.room]?.displayName || ch.from.room} → ${resMap[ch.to.room]?.displayName || ch.to.room}`
                );
              }
              return `
                <div class="change-card ${ch.wasRepair ? 'repaired' : ''}">
                  <div class="change-title">
                    <span>${esc(ch.classGroup)} · ${esc(ch.subject)}</span>
                    ${ch.wasRepair ? '<span class="mini-badge repaired">Repaired</span>' : '<span class="mini-badge changed">Fixed</span>'}
                  </div>
                  <div class="change-diff">${esc(parts.join('  |  '))}</div>
                  <div class="change-why"><strong>Why:</strong> ${esc(ch.reason)}</div>
                </div>
              `;
            })
            .join('')
        : '';

      const unresolvedHtml = rep.unresolved.length
        ? rep.unresolved
            .map(
              (u) => `
              <div class="callout danger">
                <strong>No solution for ${esc(u.classGroup)} ${esc(u.subject)} (${esc(u.slotLabel)})</strong><br/>
                ${esc(u.reason)} No teacher or room was invented.
              </div>
            `
            )
            .join('')
        : '';

      const sourceLabel = rep.source === 'gemini' ? 'Gemini AI' : 'Smart Local NLP';
      const fallbackNote = rep.aiFallbackReason
        ? `<span class="meta-pill" title="AI unavailable, fell back cleanly">Fallback</span>`
        : '';

      return `
        <div class="report-block">
          <div class="report-head">
            <span class="report-query">“${esc(rep.query)}”</span>
            <span style="display:flex;align-items:center;gap:6px;">
              ${fallbackNote}
              <span class="parser-badge ${rep.source === 'gemini' ? '' : 'local'}">${sourceLabel}</span>
              <span class="muted" style="font-size:11px;">${esc(rep.timestamp)}</span>
            </span>
          </div>
          <div class="report-body">
            <div>
              <div class="report-section-label">Understood</div>
              <div class="parsed-meta">
                <span class="meta-pill">${rep.action === 'restore' ? '✓ Restored' : '⚠ Unavailable'}: ${esc(rep.parsedEntities.join(', '))}</span>
                <span class="meta-pill">🕒 ${esc(rep.timeLabel)}</span>
              </div>
            </div>
            <div>
              <div class="report-section-label">Affected Classes (${rep.affectedSessions.length})</div>
              ${affectedHtml}
            </div>
            ${invalidatedHtml}
            ${changesHtml ? `<div><div class="report-section-label">Changes & Reasoning</div><div style="display:flex;flex-direction:column;gap:8px;">${changesHtml}</div></div>` : ''}
            ${unresolvedHtml ? `<div><div class="report-section-label">Cannot Be Fixed</div><div style="display:flex;flex-direction:column;gap:8px;">${unresolvedHtml}</div></div>` : ''}
          </div>
        </div>
      `;
    })
    .join('');
}

function renderNotice() {
  document.querySelectorAll('[data-notice-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.noticeMode === state.noticeMode);
  });
  const noticeText = generateStudentNotice(state.dataset, state.lastResult, state.noticeMode);
  document.getElementById('notice-text').textContent = noticeText;

  const waBtn = document.getElementById('btn-whatsapp');
  waBtn.href = `https://wa.me/?text=${encodeURIComponent(noticeText)}`;
}

function renderAll() {
  renderHeaderStatus();
  renderKPIs();
  renderDisruptionsBar();
  renderTimetable();
  renderResourceMatrix();
  renderVerifier();
  renderClarifyPrompt();
  renderReports();
  renderNotice();
}

// ---------- Modals ----------
function openSettingsModal() {
  const cfg = getAIConfig();
  document.getElementById('ai-enabled').checked = cfg.enabled;
  document.getElementById('ai-key').value = cfg.apiKey;
  document.getElementById('ai-model').value = cfg.model;
  document.getElementById('server-ai-note').textContent = state.serverStatus.serverAI
    ? 'Server proxy /api/parse is active with a server-side Gemini API key.'
    : 'Running in pure browser mode. Without a key, ClassRescue uses its built-in Smart Local NLP parser — always verified by the deterministic clash solver.';
  document.getElementById('modal-settings').classList.remove('hidden');
}

function closeSettingsModal() {
  document.getElementById('modal-settings').classList.add('hidden');
}

// ---------- Visual No-Code Data Editor ----------
let editorDraft = null;
let editorTab = 'lectures';

function openDataModal() {
  editorDraft = cloneDataset(state.dataset);
  editorTab = 'lectures';
  document.getElementById('data-error').classList.add('hidden');
  renderDataEditor();
  document.getElementById('modal-data').classList.remove('hidden');
}

function closeDataModal() {
  editorDraft = null;
  document.getElementById('modal-data').classList.add('hidden');
}

function showDataError(msg) {
  const errEl = document.getElementById('data-error');
  if (!msg) {
    errEl.classList.add('hidden');
    errEl.textContent = '';
    return;
  }
  errEl.textContent = msg;
  errEl.classList.remove('hidden');
}

function makeAliases(name, kind) {
  const lower = name.trim().toLowerCase();
  if (kind === 'faculty') {
    return [lower, `${lower} sir`, `${lower} mam`];
  }
  const numOnly = lower.replace(/^(room|rm|cr)\s+/i, '');
  if (/^\d+$/.test(numOnly)) {
    return [numOnly, `room ${numOnly}`, `rm ${numOnly}`, `cr ${numOnly}`];
  }
  const compact = lower.replace(/\s+/g, '');
  return [lower, compact, lower.replace(/\s+/g, '-')];
}

function renderDataEditor() {
  if (!editorDraft) return;
  showDataError('');

  document.querySelectorAll('[data-data-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.dataTab === editorTab);
  });

  const body = document.getElementById('data-editor-body');
  const faculties = editorDraft.resources.filter((r) => r.kind === 'faculty');
  const rooms = editorDraft.resources.filter((r) => r.kind === 'room');

  if (editorTab === 'lectures') {
    body.innerHTML = `
      <div class="editor-table-wrap">
        <table class="editor-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Class</th>
              <th>Subject</th>
              <th>Faculty</th>
              <th>Room</th>
              <th style="text-align:center;">Lab</th>
              <th style="width:38px;"></th>
            </tr>
          </thead>
          <tbody>
            ${editorDraft.sessions
              .map(
                (s, idx) => `
              <tr>
                <td>
                  <select class="editor-select" data-sess-field="slotId" data-idx="${idx}">
                    ${editorDraft.slots
                      .map(
                        (sl) =>
                          `<option value="${esc(sl.id)}" ${sl.id === s.slotId ? 'selected' : ''}>${esc(sl.label)}</option>`
                      )
                      .join('')}
                  </select>
                </td>
                <td>
                  <input class="editor-input" type="text" value="${esc(s.classGroup)}" data-sess-field="classGroup" data-idx="${idx}" placeholder="SY-A" />
                </td>
                <td>
                  <input class="editor-input" type="text" value="${esc(s.subject)}" data-sess-field="subject" data-idx="${idx}" placeholder="DSA" />
                </td>
                <td>
                  <select class="editor-select" data-sess-field="faculty" data-idx="${idx}">
                    ${faculties
                      .map(
                        (f) =>
                          `<option value="${esc(f.id)}" ${f.id === s.faculty ? 'selected' : ''}>${esc(f.name)}</option>`
                      )
                      .join('')}
                  </select>
                </td>
                <td>
                  <select class="editor-select" data-sess-field="room" data-idx="${idx}">
                    ${rooms
                      .map(
                        (rm) =>
                          `<option value="${esc(rm.id)}" ${rm.id === s.room ? 'selected' : ''}>${esc(rm.displayName)}</option>`
                      )
                      .join('')}
                  </select>
                </td>
                <td style="text-align:center;">
                  <label class="editor-lab-check" title="Requires a lab room">
                    <input type="checkbox" ${s.isLab ? 'checked' : ''} data-sess-field="isLab" data-idx="${idx}" />
                  </label>
                </td>
                <td>
                  <button type="button" class="editor-del-btn" data-del-sess="${idx}" title="Delete lecture">🗑</button>
                </td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      </div>
      <div class="editor-toolbar">
        <button type="button" class="btn btn-sm" id="btn-add-lecture">+ Add Lecture</button>
        <span class="editor-note">${editorDraft.sessions.length} lecture(s) scheduled</span>
      </div>
    `;

    body.querySelectorAll('[data-sess-field]').forEach((el) => {
      const eventName = el.tagName === 'INPUT' && el.type === 'text' ? 'input' : 'change';
      el.addEventListener(eventName, () => {
        const idx = Number(el.dataset.idx);
        const field = el.dataset.sessField;
        editorDraft.sessions[idx][field] =
          field === 'isLab' ? el.checked : el.value;
      });
    });

    body.querySelectorAll('[data-del-sess]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.delSess);
        editorDraft.sessions.splice(idx, 1);
        renderDataEditor();
      });
    });

    document.getElementById('btn-add-lecture').addEventListener('click', () => {
      const defaultFac = faculties[0]?.id || '';
      const defaultRoom = rooms.find((r) => r.roomType === 'classroom')?.id || rooms[0]?.id || '';
      editorDraft.sessions.push({
        id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        slotId: editorDraft.slots[0]?.id || '10-11',
        classGroup: 'SY-A',
        subject: 'New Subject',
        faculty: defaultFac,
        room: defaultRoom,
        isLab: false,
      });
      renderDataEditor();
    });
    return;
  }

  if (editorTab === 'faculties') {
    body.innerHTML = `
      <div class="editor-table-wrap">
        <table class="editor-table">
          <thead>
            <tr>
              <th style="min-width:160px;">Faculty Name</th>
              <th>Free Periods (click to toggle)</th>
              <th style="width:38px;"></th>
            </tr>
          </thead>
          <tbody>
            ${faculties
              .map((f) => {
                const freeList = editorDraft.freePeriods[f.id] || [];
                return `
                  <tr>
                    <td>
                      <input class="editor-input" type="text" value="${esc(f.name)}" data-res-rename="${esc(f.id)}" placeholder="Faculty name" />
                    </td>
                    <td>
                      <div class="slot-toggle-group">
                        ${editorDraft.slots
                          .map((sl) => {
                            const on = freeList.includes(sl.id);
                            return `
                              <label class="slot-toggle ${on ? 'is-on' : ''}">
                                <input type="checkbox" ${on ? 'checked' : ''} data-free-res="${esc(f.id)}" data-free-slot="${esc(sl.id)}" />
                                ${on ? '✓ ' : ''}${esc(sl.label)}
                              </label>
                            `;
                          })
                          .join('')}
                      </div>
                    </td>
                    <td>
                      <button type="button" class="editor-del-btn" data-del-res="${esc(f.id)}" title="Delete faculty">🗑</button>
                    </td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
      <div class="editor-toolbar">
        <button type="button" class="btn btn-sm" id="btn-add-faculty">+ Add Faculty</button>
        <span class="editor-note">${faculties.length} faculty member(s) · Green pills mean free for substitution</span>
      </div>
    `;

    bindResourceEditorEvents(body, 'faculty');
    document.getElementById('btn-add-faculty').addEventListener('click', () => {
      const baseName = `Faculty ${faculties.length + 1}`;
      let name = baseName;
      let n = 1;
      while (editorDraft.resources.some((r) => r.id.toLowerCase() === name.toLowerCase())) {
        n++;
        name = `${baseName} ${n}`;
      }
      editorDraft.resources.push({
        id: name,
        name,
        displayName: `Prof. ${name}`,
        kind: 'faculty',
        aliases: makeAliases(name, 'faculty'),
      });
      editorDraft.freePeriods[name] = editorDraft.slots.map((s) => s.id);
      renderDataEditor();
    });
    return;
  }

  // Rooms & Labs tab
  body.innerHTML = `
    <div class="editor-table-wrap">
      <table class="editor-table">
        <thead>
          <tr>
            <th style="min-width:140px;">Room / Lab Name</th>
            <th style="width:130px;">Type</th>
            <th>Free Periods (click to toggle)</th>
            <th style="width:38px;"></th>
          </tr>
        </thead>
        <tbody>
          ${rooms
            .map((rm) => {
              const freeList = editorDraft.freePeriods[rm.id] || [];
              return `
                <tr>
                  <td>
                    <input class="editor-input" type="text" value="${esc(rm.name)}" data-res-rename="${esc(rm.id)}" placeholder="304 or Lab 3" />
                  </td>
                  <td>
                    <select class="editor-select" data-room-type="${esc(rm.id)}">
                      <option value="classroom" ${rm.roomType === 'classroom' ? 'selected' : ''}>Classroom</option>
                      <option value="lab" ${rm.roomType === 'lab' ? 'selected' : ''}>Lab</option>
                    </select>
                  </td>
                  <td>
                    <div class="slot-toggle-group">
                      ${editorDraft.slots
                        .map((sl) => {
                          const on = freeList.includes(sl.id);
                          return `
                            <label class="slot-toggle ${on ? 'is-on' : ''}">
                              <input type="checkbox" ${on ? 'checked' : ''} data-free-res="${esc(rm.id)}" data-free-slot="${esc(sl.id)}" />
                              ${on ? '✓ ' : ''}${esc(sl.label)}
                            </label>
                          `;
                        })
                        .join('')}
                    </div>
                  </td>
                  <td>
                    <button type="button" class="editor-del-btn" data-del-res="${esc(rm.id)}" title="Delete room">🗑</button>
                  </td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    </div>
    <div class="editor-toolbar">
      <button type="button" class="btn btn-sm" id="btn-add-room">+ Add Room / Lab</button>
      <span class="editor-note">${rooms.length} room(s) / lab(s) · Lab sessions can only use rooms marked Lab</span>
    </div>
  `;

  bindResourceEditorEvents(body, 'room');
  body.querySelectorAll('[data-room-type]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const rm = editorDraft.resources.find((r) => r.id === sel.dataset.roomType);
      if (rm) rm.roomType = sel.value;
    });
  });

  document.getElementById('btn-add-room').addEventListener('click', () => {
    let idx = 304;
    while (editorDraft.resources.some((r) => r.id === String(idx))) idx++;
    const name = String(idx);
    editorDraft.resources.push({
      id: name,
      name,
      displayName: `Room ${name}`,
      kind: 'room',
      roomType: 'classroom',
      aliases: makeAliases(name, 'room'),
    });
    editorDraft.freePeriods[name] = editorDraft.slots.map((s) => s.id);
    renderDataEditor();
  });
}

function bindResourceEditorEvents(body, kind) {
  body.querySelectorAll('[data-free-res]').forEach((chk) => {
    chk.addEventListener('change', () => {
      const resId = chk.dataset.freeRes;
      const slotId = chk.dataset.freeSlot;
      const list = new Set(editorDraft.freePeriods[resId] || []);
      if (chk.checked) list.add(slotId);
      else list.delete(slotId);
      editorDraft.freePeriods[resId] = editorDraft.slots
        .map((s) => s.id)
        .filter((id) => list.has(id));
      renderDataEditor();
    });
  });

  body.querySelectorAll('[data-res-rename]').forEach((input) => {
    input.addEventListener('change', () => {
      const oldId = input.dataset.resRename;
      const newName = input.value.trim();
      if (!newName) {
        showDataError('Name cannot be empty.');
        input.value = oldId;
        return;
      }
      if (
        newName !== oldId &&
        editorDraft.resources.some((r) => r.id.toLowerCase() === newName.toLowerCase())
      ) {
        showDataError(`"${newName}" already exists. Please choose a different name.`);
        input.value = oldId;
        return;
      }
      const res = editorDraft.resources.find((r) => r.id === oldId);
      if (!res) return;
      res.id = newName;
      res.name = newName;
      res.displayName =
        kind === 'faculty'
          ? `Prof. ${newName}`
          : /^\d+$/.test(newName)
          ? `Room ${newName}`
          : newName;
      res.aliases = makeAliases(newName, kind);

      if (editorDraft.freePeriods[oldId]) {
        editorDraft.freePeriods[newName] = editorDraft.freePeriods[oldId];
        delete editorDraft.freePeriods[oldId];
      }
      for (const s of editorDraft.sessions) {
        if (kind === 'faculty' && s.faculty === oldId) s.faculty = newName;
        if (kind === 'room' && s.room === oldId) s.room = newName;
      }
      renderDataEditor();
    });
  });

  body.querySelectorAll('[data-del-res]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const resId = btn.dataset.delRes;
      const usedIn = editorDraft.sessions.find((s) =>
        kind === 'faculty' ? s.faculty === resId : s.room === resId
      );
      if (usedIn) {
        showDataError(
          `Cannot delete "${resId}" because it is assigned to ${usedIn.classGroup} ${usedIn.subject}. Change or delete that lecture first.`
        );
        return;
      }
      editorDraft.resources = editorDraft.resources.filter((r) => r.id !== resId);
      delete editorDraft.freePeriods[resId];
      renderDataEditor();
    });
  });
}

function applyCustomDataset() {
  if (!editorDraft) return;
  for (const s of editorDraft.sessions) {
    if (!s.classGroup.trim() || !s.subject.trim()) {
      showDataError('Every lecture must have a class name and subject.');
      editorTab = 'lectures';
      renderDataEditor();
      return;
    }
    s.classGroup = s.classGroup.trim();
    s.subject = s.subject.trim();
  }
  state.dataset = cloneDataset(editorDraft);
  resetDay();
  closeDataModal();
  showToast('Timetable data saved');
}

// ---------- Event Wiring ----------
async function init() {
  initBaseAssignments();

  document.getElementById('btn-rescue').addEventListener('click', () => handleSubmitMessage());
  document.getElementById('disruption-input').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey || !e.shiftKey) && e.key === 'Enter') {
      e.preventDefault();
      handleSubmitMessage();
    }
  });

  document.getElementById('btn-undo').addEventListener('click', undoLast);
  document.getElementById('btn-reset').addEventListener('click', resetDay);

  document.getElementById('toggle-reschedule').addEventListener('change', (e) => {
    state.allowReschedule = e.target.checked;
    if (state.disruptions.length) {
      const result = solveTimetable(state.dataset, state.disruptions, state.assignments, {
        allowReschedule: state.allowReschedule,
      });
      state.assignments = result.assignments;
      state.lastResult = result;
      state.latestChangedIds = new Set([
        ...result.changesFromPrev.map((c) => c.sessionId),
        ...result.unresolvedSessions.map((u) => u.sessionId),
      ]);
      renderAll();
      showToast(
        state.allowReschedule
          ? 'Time-slot rescheduling enabled'
          : 'Locked to original periods only'
      );
    }
  });

  document.querySelectorAll('[data-notice-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.noticeMode = btn.dataset.noticeMode;
      renderNotice();
    });
  });

  document.getElementById('btn-copy-notice').addEventListener('click', async () => {
    const text = document.getElementById('notice-text').textContent;
    try {
      await navigator.clipboard.writeText(text);
      showToast('Student notice copied to clipboard');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast('Student notice copied');
    }
  });

  // Settings modal
  document.getElementById('parser-mode-btn').addEventListener('click', openSettingsModal);
  document.getElementById('btn-close-settings').addEventListener('click', closeSettingsModal);
  document.getElementById('btn-cancel-settings').addEventListener('click', closeSettingsModal);
  document.getElementById('btn-save-settings').addEventListener('click', () => {
    saveAIConfig({
      enabled: document.getElementById('ai-enabled').checked,
      apiKey: document.getElementById('ai-key').value,
      model: document.getElementById('ai-model').value,
    });
    closeSettingsModal();
    renderHeaderStatus();
    showToast('Parser settings saved');
  });

  // Data editor modal
  document.getElementById('btn-edit-data').addEventListener('click', openDataModal);
  document.getElementById('btn-close-data').addEventListener('click', closeDataModal);
  document.getElementById('btn-cancel-data').addEventListener('click', closeDataModal);
  document.getElementById('btn-restore-default-data').addEventListener('click', () => {
    editorDraft = getDefaultDataset();
    renderDataEditor();
  });
  document.querySelectorAll('[data-data-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      editorTab = btn.dataset.dataTab;
      renderDataEditor();
    });
  });
  document.getElementById('btn-apply-data').addEventListener('click', applyCustomDataset);

  // Close modals on backdrop click
  document.querySelectorAll('.modal-backdrop').forEach((bd) => {
    bd.addEventListener('click', (e) => {
      if (e.target === bd) bd.classList.add('hidden');
    });
  });

  renderAll();
  state.serverStatus = await checkServerAIStatus();
  renderHeaderStatus();
}

init();
