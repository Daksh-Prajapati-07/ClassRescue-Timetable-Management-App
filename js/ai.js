/**
 * ClassRescue — Optional AI (Gemini API) Intent Parser
 *
 * Security & correctness principle:
 * The LLM ONLY parses everyday language into structured JSON intent.
 * It NEVER assigns classes directly, NEVER invents resources, and NEVER
 * bypasses the deterministic solver or independent clash verifier.
 */

import { parseDisruptionLocal, formatSlotRangeLabel } from './parser.js';

const STORAGE_KEY = 'classrescue_gemini_config';

export function getAIConfig() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { apiKey: '', model: 'gemini-2.0-flash', enabled: false };
    const parsed = JSON.parse(raw);
    return {
      apiKey: (parsed.apiKey || '').trim(),
      model: parsed.model || 'gemini-2.0-flash',
      enabled: Boolean(parsed.enabled && parsed.apiKey),
    };
  } catch {
    return { apiKey: '', model: 'gemini-2.0-flash', enabled: false };
  }
}

export function saveAIConfig(cfg) {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      apiKey: (cfg.apiKey || '').trim(),
      model: cfg.model || 'gemini-2.0-flash',
      enabled: Boolean(cfg.enabled),
    })
  );
}

/**
 * Checks if our optional local server proxy (`server.py`) has a server-side API key.
 */
export async function checkServerAIStatus() {
  try {
    const res = await fetch('/api/status', { method: 'GET' });
    if (!res.ok) return { serverAI: false };
    return await res.json();
  } catch {
    return { serverAI: false };
  }
}

function buildSystemPrompt(dataset) {
  const faculty = dataset.resources.filter((r) => r.kind === 'faculty').map((r) => r.id);
  const rooms = dataset.resources
    .filter((r) => r.kind === 'room')
    .map((r) => `${r.id} (${r.roomType})`);
  const slots = dataset.slots.map((s) => `${s.id} (${s.short})`);

  return [
    'You are the natural-language parser for ClassRescue, a college timetable disruption app.',
    'Parse the coordinator message into strict JSON matching ONLY these known entities and slots:',
    `Faculty IDs: ${JSON.stringify(faculty)}`,
    `Room IDs: ${JSON.stringify(rooms)}`,
    `Slot IDs: ${JSON.stringify(slots)}`,
    '',
    'Rules:',
    '1. "after 11" / "post 11" / "from 11 onwards" -> all slots starting >= 11 (e.g. ["11-12","12-1"]).',
    '2. "today" / "all day" / "full day" -> all slot IDs.',
    '3. If the message does NOT specify a time period OR is ambiguous OR mentions an unknown teacher/room, return status="clarify" with a concise helpful question. Do NOT guess.',
    '4. If someone says a resource is "back" or "fixed", action="restore". Otherwise action="unavailable".',
    '5. Respond with ONLY valid JSON (no markdown fences):',
    '   If clear: {"status":"ok","action":"unavailable"|"restore","resourceIds":[...],"slotIds":[...],"reason":"short note"}',
    '   If unclear: {"status":"clarify","question":"..."}',
  ].join('\n');
}

function validateAIResult(json, rawText, dataset) {
  if (!json || typeof json !== 'object') return null;
  if (json.status === 'clarify' && json.question) {
    return {
      status: 'clarify',
      question: String(json.question),
      options: [],
      rawText,
      source: 'gemini',
    };
  }
  if (json.status === 'ok') {
    const validResSet = new Set(dataset.resources.map((r) => r.id));
    const validSlotSet = new Set(dataset.slots.map((s) => s.id));
    const resourceIds = (Array.isArray(json.resourceIds) ? json.resourceIds : []).filter((id) =>
      validResSet.has(id)
    );
    const slotIds = (Array.isArray(json.slotIds) ? json.slotIds : []).filter((id) =>
      validSlotSet.has(id)
    );

    if (!resourceIds.length || !slotIds.length) {
      return {
        status: 'clarify',
        question:
          'I need a valid teacher/room from the timetable and a specific period. Who or what is unavailable, and from what time?',
        options: [],
        rawText,
        source: 'gemini',
      };
    }

    const resNames = resourceIds
      .map((id) => {
        const r = dataset.resources.find((x) => x.id === id);
        return r ? (r.kind === 'faculty' ? r.name : r.displayName) : id;
      })
      .join(' & ');

    const timeLabel = formatSlotRangeLabel(dataset.slots, slotIds);
    const action = json.action === 'restore' ? 'restore' : 'unavailable';

    return {
      status: 'ok',
      action,
      resourceIds,
      slotIds,
      timeLabel,
      summary:
        action === 'restore'
          ? `${resNames} marked available again`
          : `${resNames} unavailable · ${timeLabel}`,
      rawText,
      source: 'gemini',
    };
  }
  return null;
}

/**
 * Parse disruption using Gemini (server proxy or client key), with safe fallback to local NLP.
 */
export async function parseDisruptionSmart(text, dataset, serverStatus = { serverAI: false }) {
  const cfg = getAIConfig();
  const useClientKey = cfg.enabled && cfg.apiKey;
  const useServerProxy = !useClientKey && serverStatus.serverAI;

  if (!useClientKey && !useServerProxy) {
    return parseDisruptionLocal(text, dataset);
  }

  try {
    let rawJsonText = '';

    if (useServerProxy) {
      const resp = await fetch('/api/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: text,
          prompt: buildSystemPrompt(dataset),
        }),
      });
      if (!resp.ok) throw new Error(`Server AI HTTP ${resp.status}`);
      const data = await resp.json();
      rawJsonText = data.text || '';
    } else {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        cfg.model
      )}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`;

      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: `${buildSystemPrompt(dataset)}\n\nCoordinator message: "${text}"`,
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
          },
        }),
      });
      if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}`);
      const data = await resp.json();
      rawJsonText =
        data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    }

    const cleaned = rawJsonText
      .trim()
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/\s*```$/, '');
    const parsed = JSON.parse(cleaned);
    const validated = validateAIResult(parsed, text, dataset);
    if (validated) return validated;
  } catch (err) {
    console.warn('AI parse fallback to local NLP:', err);
    const local = parseDisruptionLocal(text, dataset);
    return { ...local, aiFallbackReason: err.message || 'AI unavailable' };
  }

  return parseDisruptionLocal(text, dataset);
}
