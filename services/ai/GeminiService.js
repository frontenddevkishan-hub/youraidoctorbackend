/**
 * AI Service — Gemini Primary, Groq Fallback
 *
 * Two exports:
 *   generateContent(systemPrompt, userMessage) → plain text string or null
 *     Used by non-medical branches (off-topic, medication, etc.)
 *
 *   generateStructuredIntake(systemPrompt, conversationHistory) → parsed JSON object
 *     Used by IntakeFlowEngine for structured intake flow responses.
 *     Expects LLM to return a JSON object, parses it and returns the object.
 */

import fetch from 'node-fetch';

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';

const GEMINI_MODELS = [
    process.env.GEMINI_MODEL,
    'gemini-3-flash-preview',
    'gemini-3.1-flash-lite-preview',
    'gemini-flash-latest'
].filter(Boolean);

const GROQ_MODELS = [
    process.env.GROQ_MODEL,
    'openai/gpt-oss-120b',
    'openai/gpt-oss-20b',
    'qwen/qwen3.8-27b'
].filter(Boolean);

/**
 * Normalizes a chat history into alternating non-empty { role: 'user'|'assistant', content: string } turns.
 */
function normalizeHistory(input) {
    const raw = Array.isArray(input)
        ? input
        : [{ role: 'user', content: String(input || '') }];

    const normalized = [];
    for (const item of raw) {
        if (!item) continue;
        const text = typeof item.content === 'string'
            ? item.content.trim()
            : (typeof item.message === 'string' ? item.message.trim() : '');
        if (!text) continue;
        const role = (item.role === 'assistant' || item.role === 'model' || item.sender === 'ai')
            ? 'assistant'
            : 'user';
        if (normalized.length > 0 && normalized[normalized.length - 1].role === role) {
            normalized[normalized.length - 1].content += '\n' + text;
        } else {
            normalized.push({ role, content: text });
        }
    }
    while (normalized.length > 0 && normalized[0].role !== 'user') {
        normalized.shift();
    }
    return normalized;
}

/* ══════════════════════════════════════════════════════════════════════════════
   PLAIN TEXT GENERATION (used by conversational & non-intake branches)
   ══════════════════════════════════════════════════════════════════════════════ */

export async function generateContent(systemPrompt = '', userMessageOrHistory = '') {
    const history = normalizeHistory(userMessageOrHistory);
    if (history.length === 0) return null;

    // Try Gemini first
    if (GEMINI_API_KEY) {
        try {
            const reply = await callGeminiPlain(systemPrompt, history);
            if (reply) return reply;
        } catch (e) {
            console.warn('[AIService/Gemini] Plain text call failed:', e.message);
        }
    }

    // Fallback to Groq
    if (GROQ_API_KEY) {
        try {
            const reply = await callGroqPlain(systemPrompt, history);
            if (reply) return reply;
        } catch (e) {
            console.warn('[AIService/Groq] Plain text fallback failed:', e.message);
        }
    }

    return null;
}

/* ══════════════════════════════════════════════════════════════════════════════
   STRUCTURED INTAKE GENERATION (used by IntakeFlowEngine)
   ══════════════════════════════════════════════════════════════════════════════ */

/**
 * @param {string} systemPrompt - The intake system prompt
 * @param {Array} conversationHistory - Array of {role, content} pairs
 * @returns {Object} Parsed JSON from the LLM
 */
export async function generateStructuredIntake(systemPrompt, conversationHistory) {
    // Try Gemini first
    if (GEMINI_API_KEY) {
        try {
            const result = await callGeminiStructured(systemPrompt, conversationHistory);
            if (result) return result;
        } catch (e) {
            console.warn('[AIService/Gemini] Structured call failed, falling back to Groq:', e.message);
        }
    }

    // Fallback to Groq
    if (GROQ_API_KEY) {
        try {
            const result = await callGroqStructured(systemPrompt, conversationHistory);
            if (result) return result;
        } catch (e) {
            console.error('[AIService/Groq] Structured fallback also failed:', e.stack || e.message);
        }
    }

    throw new Error('Both Gemini and Groq AI calls failed.');
}

/* ══════════════════════════════════════════════════════════════════════════════
   GEMINI IMPLEMENTATION
   ══════════════════════════════════════════════════════════════════════════════ */

async function callGeminiPlain(systemPrompt, history) {
    const contents = history.map(h => ({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: h.content }]
    }));

    const body = {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: {
            maxOutputTokens: 900,
            temperature: 0.7
        }
    };

    for (const model of GEMINI_MODELS) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 14000);
        try {
            const res = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                    signal: controller.signal
                }
            );
            clearTimeout(timeoutId);

            if (!res.ok) {
                const errText = await res.text();
                console.warn(`[AIService/Gemini] Model ${model} returned ${res.status}: ${errText.substring(0, 150)}`);
                continue;
            }

            const data = await res.json();
            const reply = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('').trim();
            if (reply) return reply;
        } catch (e) {
            clearTimeout(timeoutId);
            console.warn(`[AIService/Gemini] Model ${model} call failed:`, e.message);
        }
    }

    return null;
}

async function callGeminiStructured(systemPrompt, conversationHistory) {
    // Convert conversation history to alternating Gemini format
    const normalized = normalizeHistory(conversationHistory);
    const contents = normalized.map(h => ({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: h.content }]
    }));

    const body = {
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents,
        generationConfig: {
            maxOutputTokens: 2500,
            temperature: 0.6,
            responseMimeType: 'application/json'
        }
    };

    for (const model of GEMINI_MODELS) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 22000);
        try {
            const res = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                    signal: controller.signal
                }
            );
            clearTimeout(timeoutId);

            if (!res.ok) {
                const errText = await res.text();
                console.warn(`[AIService/Gemini] Model ${model} returned ${res.status}: ${errText.substring(0, 150)}`);
                continue;
            }

            const data = await res.json();
            const rawText = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
            const parsed = parseModelJson(rawText);
            if (parsed) return parsed;
        } catch (e) {
            clearTimeout(timeoutId);
            console.warn(`[AIService/Gemini] Model ${model} call failed:`, e.message);
        }
    }

    throw new Error('All Gemini models failed');
}

/* ══════════════════════════════════════════════════════════════════════════════
   GROQ IMPLEMENTATION (OpenAI-compatible API)
   ══════════════════════════════════════════════════════════════════════════════ */

async function callGroqPlain(systemPrompt, history) {
    const messages = [
        { role: 'system', content: systemPrompt },
        ...history
    ];

    for (const model of GROQ_MODELS) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 10000);
        try {
            const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${GROQ_API_KEY}`
                },
                body: JSON.stringify({
                    model,
                    messages,
                    max_tokens: 900,
                    temperature: 0.7
                }),
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (!res.ok) {
                const errText = await res.text();
                console.warn(`[AIService/Groq] Model ${model} returned ${res.status}: ${errText.substring(0, 150)}`);
                continue;
            }

            const data = await res.json();
            const reply = (data?.choices?.[0]?.message?.content || '')
                .replace(/<think>[\s\S]*?<\/think>/gi, '')
                .trim();
            if (reply) return reply;
        } catch (e) {
            clearTimeout(timeoutId);
            console.warn(`[AIService/Groq] Model ${model} call failed:`, e.message);
        }
    }

    return null;
}

async function callGroqStructured(systemPrompt, conversationHistory) {
    const messages = [
        { role: 'system', content: systemPrompt },
        ...normalizeHistory(conversationHistory)
    ];

    for (const model of GROQ_MODELS) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 12000);
        try {
            const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${GROQ_API_KEY}`
                },
                body: JSON.stringify({
                    model,
                    messages,
                    max_tokens: 1500,
                    temperature: 0.6,
                    response_format: { type: 'json_object' }
                }),
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (res.ok) {
                const data = await res.json();
                const rawText = data?.choices?.[0]?.message?.content || '';
                return parseModelJson(rawText);
            }

            if (res.status === 429) {
                console.warn(`[AIService/Groq] Model ${model} rate limited (429), trying next model...`);
                continue;
            }

            const errText = await res.text();
            console.warn(`[AIService/Groq] Model ${model} returned ${res.status}: ${errText.substring(0, 150)}`);
        } catch (e) {
            clearTimeout(timeoutId);
            console.warn(`[AIService/Groq] Model ${model} call failed:`, e.message);
            if (model === GROQ_MODELS[GROQ_MODELS.length - 1]) throw e;
        }
    }
    throw new Error('All Groq models failed');
}

/* ── JSON parser ──────────────────────────────────────────────────────────── */

function parseModelJson(rawText) {
    if (!rawText || typeof rawText !== 'string') return null;
    const clean = rawText
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/```json|```/g, '')
        .trim();
    try {
        return JSON.parse(clean);
    } catch (e) {
        // Try to extract JSON from within the text
        const jsonMatch = clean.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            try {
                return JSON.parse(jsonMatch[0]);
            } catch (innerErr) {
                // Continue to regex extractor below
            }
        }

        // Resilient regex extractor fallback for structured intake
        const replyMatch = clean.match(/"reply"\s*:\s*"((?:\\.|[^"\\])*)"/);
        const stageMatch = clean.match(/"currentStage"\s*:\s*"([a-z]+)"/i);
        if (replyMatch && replyMatch[1]) {
            return {
                reply: replyMatch[1].replace(/\\n/g, '\n').replace(/\\"/g, '"'),
                currentStage: stageMatch ? stageMatch[1] : 'followup',
                slots: { symptom: null, area: null, severity: null, duration: null },
                newFollowupNotes: [],
                conclusion: null
            };
        }

        throw new Error(`Failed to parse LLM JSON: ${clean.substring(0, 100)}...`);
    }
}
