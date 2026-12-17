/**
 * Intake Flow Engine
 * Core state machine implementing the 4-stage conversation flow:
 *   core → followup → conclusion → ongoing
 *
 * Uses Gemini (primary) / Groq (fallback) with structured JSON responses.
 * All slot extraction, stage transitions, and follow-up logic is controlled
 * by the LLM — no hardcoded fallback text that repeats.
 * Includes anonymized shared pattern caching to accelerate common non-urgent cases.
 */

import { retrieveIntakeRows, matchFirstAid } from './IntakeDataRetrieval.js';
import { buildIntakeSystemPrompt, buildIntakePayload } from './IntakePromptBuilder.js';
import { generateStructuredIntake } from './GeminiService.js';
import { cacheService } from './CacheService.js';
import { logger } from './Logger.js';
import aiLearningModel from '../../models/aiLearningModel.js';

/* ── Emergency keyword safety net ─────────────────────────────────────────── */
const EMERGENCY_KEYWORDS = [
    'suicidal', 'want to die', 'kill myself', "can't breathe", 'cannot breathe',
    'chest pain radiating', 'worst headache of my life', 'stroke', "can't feel my",
    'unconscious', 'not breathing', 'severe bleeding', 'overdose', 'throat closing',
    'heart attack', 'cardiac arrest', 'seizure', 'convulsions'
];

function checkEmergency(text) {
    const lower = text.toLowerCase();
    return EMERGENCY_KEYWORDS.some(k => lower.includes(k));
}

/* ── Pediatric detection safety net ───────────────────────────────────────── */
const PEDIATRIC_PATTERNS = /\b(child|children|toddler|toddlers|infant|infants|baby|babies|kid|kids|boy|girl|son|daughter|pediatric|newborn|baby's|child's|(\d+)\s*(?:year|yr|month|mth)s?\s*old)\b/i;

function isPediatricCase(message, user, conversationHistory) {
    if (message && PEDIATRIC_PATTERNS.test(message)) return true;
    if (user?.dob) {
        const birthYear = new Date(user.dob).getFullYear();
        if (!isNaN(birthYear) && (new Date().getFullYear() - birthYear) < 18) return true;
    }
    for (const h of conversationHistory || []) {
        if (h.content && typeof h.content === 'string' && PEDIATRIC_PATTERNS.test(h.content)) return true;
    }
    return false;
}

/* ── Anonymized Shared Pattern Cache Helper Functions ────────────────────── */
function bucketSeverity(text) {
    if (!text) return 'unspecified';
    const t = text.toLowerCase();
    if (/mild|slight|low|minor/.test(t)) return 'mild';
    if (/severe|intense|unbearable|extreme|worst|excruciating/.test(t)) return 'severe';
    return 'moderate';
}

function bucketDuration(text) {
    if (!text) return 'unspecified';
    const t = text.toLowerCase();
    if (/hour|today|this morning|just started|minutes|sudden/.test(t)) return 'acute';
    if (/week|month|year|chronic/.test(t)) return 'prolonged';
    if (/day/.test(t)) return 'short';
    return 'unspecified';
}

function buildPatternKey(symptomText, severityText, durationText) {
    const sym = (symptomText || 'generic').toLowerCase().replace(/[^a-z0-9]/g, '_').substring(0, 30);
    return `pattern:${sym}:${bucketSeverity(severityText)}:${bucketDuration(durationText)}`;
}

function lookupCachedPattern(slots) {
    if (!slots || !slots.symptom) return null;
    const key = buildPatternKey(slots.symptom, slots.severity, slots.duration);
    return cacheService.get(key);
}

function writePatternCache(slots, conclusion) {
    if (!slots || !slots.symptom || !conclusion) return;
    const key = buildPatternKey(slots.symptom, slots.severity, slots.duration);
    const value = {
        possibleCategories: conclusion.possibleCategories || [],
        selfCare: conclusion.selfCare || null,
        seeDoctorIf: conclusion.seeDoctorIf || '',
        urgency: conclusion.urgency || 'low',
        recommendedSpecialty: conclusion.recommendedSpecialty || 'General Physician'
    };
    cacheService.set(key, value, 86400); // 24 hours TTL
}

/* ── Thread-isolated State Reconstructor for Multi-Chat ────────────────────── */
export function reconstructIntakeFromMessages(messages) {
    if (!Array.isArray(messages) || messages.length <= 1) {
        return createInitialIntakeState();
    }

    const slots = { symptom: null, area: null, severity: null, duration: null };
    const followupNotes = [];
    let stage = 'core';
    let lastConclusion = null;
    const conversationHistory = [];

    // Parse prior turns to rebuild slots, stage, and conversation history
    for (const msg of messages) {
        const isAssistant = msg.role === 'ai' || msg.sender === 'ai' || msg.role === 'assistant' || msg.role === 'model';
        const role = isAssistant ? 'assistant' : 'user';
        const content = msg.content || msg.message || '';

        if (!content) continue;

        if (role === 'user') {
            conversationHistory.push({ role: 'user', content });
        } else {
            try {
                const parsed = typeof content === 'object' ? content : JSON.parse(content);
                if (parsed.slots) {
                    for (const [k, v] of Object.entries(parsed.slots)) {
                        if (v !== null && v !== undefined && v !== '') slots[k] = v;
                    }
                }
                if (parsed.currentStage) stage = parsed.currentStage;
                if (parsed.conclusion) lastConclusion = parsed.conclusion;
                if (Array.isArray(parsed.newFollowupNotes)) {
                    for (const n of parsed.newFollowupNotes) {
                        if (n && !followupNotes.includes(n)) followupNotes.push(n);
                    }
                }
                conversationHistory.push({ role: 'assistant', content: typeof content === 'string' ? content : JSON.stringify(content) });
            } catch {
                conversationHistory.push({ role: 'assistant', content });
            }
        }
    }

    return {
        stage,
        slots,
        followupNotes,
        conclusionCount: lastConclusion ? 1 : 0,
        lastConclusion,
        cacheLookupDone: true,
        conversationHistory
    };
}

/* ── Default intake state ─────────────────────────────────────────────────── */
export function createInitialIntakeState() {
    return {
        stage: 'core',
        slots: { symptom: null, area: null, severity: null, duration: null },
        followupNotes: [],
        conclusionCount: 0,
        lastConclusion: null,
        cacheLookupDone: false,
        conversationHistory: []
    };
}

/* ── Main entry point ─────────────────────────────────────────────────────── */

/**
 * Processes a user message through the intake flow.
 *
 * @param {Object} params
 * @param {string} params.message  - User's message text
 * @param {Array}  params.messages - Full turn history of the active chat thread
 * @param {Object} params.memory   - The user's structuredMemory (has .intake)
 * @param {Object} params.user     - User profile object
 * @returns {Object} { reply, intake, conclusion, metadata }
 */
export async function processIntakeMessage({
    message,
    memory,
    user,
    messages = [],
    language = 'English',
    patientContext = null
}) {
    // Preserve persisted intake state across turns. Only reconstruct from
    // prior client messages if server memory is cold (e.g. server restart
    // or resumed conversation from history).
    if (!memory.intake) {
        memory.intake = createInitialIntakeState();
    }
    if (
        memory.intake.conversationHistory.length === 0 &&
        Array.isArray(messages) &&
        messages.length > 1
    ) {
        const priorMessages = messages.slice(0, -1).map(m => ({
            ...m,
            content: typeof (m.content || m.message) === 'string'
                ? (m.content || m.message).replace(/<patient_context>[\s\S]*?<\/patient_context>/gi, '').trim()
                : (m.content || m.message || '')
        }));
        const rebuilt = reconstructIntakeFromMessages(priorMessages);
        memory.intake.conversationHistory = rebuilt.conversationHistory;
        for (const [k, v] of Object.entries(rebuilt.slots || {})) {
            if (v && !memory.intake.slots[k]) memory.intake.slots[k] = v;
        }
        if (rebuilt.stage && rebuilt.stage !== 'core') {
            memory.intake.stage = rebuilt.stage;
        }
    }
    const intake = memory.intake;

    // Sync any pre-parsed short-answer or memory slots into intake.slots
    if (!intake.slots.symptom && Array.isArray(memory.currentSymptoms) && memory.currentSymptoms.length > 0) {
        intake.slots.symptom = memory.currentSymptoms.join(', ');
    }
    if (!intake.slots.area && memory.painLocation) intake.slots.area = memory.painLocation;
    if (!intake.slots.severity && memory.severity) intake.slots.severity = String(memory.severity);
    if (!intake.slots.duration && memory.duration) intake.slots.duration = memory.duration;

    // ── 1. Hard-coded emergency intercept (never trust LLM alone) ─────────
    if (checkEmergency(message)) {
        return {
            reply: "🚨 This sounds like it could be an emergency. Please contact local emergency services (108/112/911) or go to the nearest emergency room right now. Your safety is the absolute priority.",
            intake,
            conclusion: null,
            metadata: {
                isEmergency: true,
                riskBadge: '🚨 CRITICAL EMERGENCY',
                recommendedSpecialty: 'Emergency Medicine',
                bookingAction: true
            }
        };
    }

    // ── 2. First Aid intercept ────────────────────────────────────────────
    const firstAidGuide = matchFirstAid(message);
    if (firstAidGuide && intake.stage === 'core' && !intake.slots.symptom) {
        let firstAidReply = `It sounds like you need **First Aid for ${firstAidGuide.title}**.\n\n`;
        firstAidReply += `**Immediate Steps:**\n` + firstAidGuide.steps.map((step, i) => `${i + 1}. ${step}`).join('\n') + `\n\n`;
        if (firstAidGuide.doNot && firstAidGuide.doNot.length > 0) {
            firstAidReply += `⚠️ **DO NOT:**\n` + firstAidGuide.doNot.map(d => `• ${d}`).join('\n') + `\n\n`;
        }
        firstAidReply += `_This is first aid advice. Please seek professional medical help immediately if the situation is severe._`;

        return {
            reply: firstAidReply,
            intake,
            conclusion: null,
            metadata: {
                intent: 'FirstAid',
                riskBadge: firstAidGuide.urgency === 'CRITICAL EMERGENCY' ? '🚨 CRITICAL EMERGENCY' : firstAidGuide.urgency,
                urgencyTier: firstAidGuide.urgency
            }
        };
    }

    // ── 3. Retrieve matching knowledge base rows ──────────────────────────
    const searchText = intake.slots.symptom || message;
    const retrievedRows = retrieveIntakeRows(searchText);

    // Check shared pattern cache once core slots are filled
    let cachedPattern = null;
    const coreComplete = intake.slots.symptom && intake.slots.area && intake.slots.severity && intake.slots.duration;
    if (coreComplete && !intake.cacheLookupDone) {
        intake.cacheLookupDone = true;
        cachedPattern = lookupCachedPattern(intake.slots);
        if (cachedPattern) {
            logger.info(`[IntakeFlow] Shared pattern cache hit for pattern key! Urgency: ${cachedPattern.urgency}`);
        }
    }

    logger.info(`[IntakeFlow] Stage: ${intake.stage} | Slots: ${JSON.stringify(intake.slots)} | Retrieved: ${retrievedRows.length} rows`);

    // ── 4. Build payload and call LLM ─────────────────────────────────────
    const isPediatric = isPediatricCase(message, user, intake.conversationHistory);
    if (isPediatric) {
        logger.info(`[IntakeFlow] Pediatric case detected — activating Pediatric Safety Guardrail.`);
    }
    const systemPrompt = buildIntakeSystemPrompt(isPediatric, { language });
    const payload = buildIntakePayload({
        stage: intake.stage,
        slots: intake.slots,
        followupNotes: intake.followupNotes,
        retrievedRows,
        cachedPattern,
        userMessage: message,
        patientContext
    });

    // Add user message to conversation history
    intake.conversationHistory.push({ role: 'user', content: payload });

    let result;
    try {
        result = await generateStructuredIntake(
            systemPrompt,
            intake.conversationHistory
        );
    } catch (err) {
        logger.error(`[IntakeFlow] LLM call failed: ${err.message}`);
        // Trim history to avoid it growing with failed attempts
        intake.conversationHistory.pop();

        // ── Clinical-quality hardcoded fallback ──────────────────────────
        // Instead of a generic error, provide a contextually appropriate
        // response based on what we've already captured. This keeps the
        // conversation clinically useful even during LLM outages.
        let fallbackReply;
        const symptom = intake.slots.symptom;
        const area = intake.slots.area;

        if (intake.stage === 'core' && !symptom) {
            // Haven't captured any info yet
            fallbackReply = "I'm experiencing a brief connection issue, but I'm still here to help. " +
                "Could you describe your main symptom — what's bothering you, and where exactly you feel it?";
        } else if (intake.stage === 'core' && symptom && !intake.slots.severity) {
            // Have symptom but missing severity/duration
            fallbackReply = `I noted you're experiencing **${symptom}**` +
                (area ? ` in the **${area}**` : '') +
                `. I had a brief hiccup, but let's continue. ` +
                `On a scale of 1-10, how would you rate the severity? And how long has this been going on?`;
        } else if (intake.stage === 'followup') {
            // In follow-up stage — ask a relevant clarifying question
            fallbackReply = `Thank you for the details about your **${symptom || 'symptoms'}**. ` +
                `I had a momentary issue but I'm back. ` +
                `Have you noticed anything that makes it better or worse? Any other symptoms accompanying it?`;
        } else {
            // Conclusion stage or fully populated — provide interim guidance
            fallbackReply = `I've noted your symptoms` +
                (symptom ? ` related to **${symptom}**` : '') +
                `. I'm having a temporary connection issue with the analysis engine. ` +
                `In the meantime: stay hydrated, rest if possible, and if your symptoms worsen significantly, ` +
                `please seek immediate medical attention. I'll be ready to continue shortly.`;
        }

        return {
            reply: fallbackReply,
            intake,
            conclusion: null,
            metadata: {
                intent: 'IntakeFlow',
                stage: intake.stage,
                slots: { ...intake.slots },
                error: true,
                fallbackUsed: true
            }
        };
    }

    // ── 5. Process LLM response ───────────────────────────────────────────

    // Merge slots (only non-null, non-empty values)
    if (result.slots) {
        for (const [key, val] of Object.entries(result.slots)) {
            if (val !== null && val !== undefined && val !== '') {
                intake.slots[key] = val;
            }
        }
    }

    // Append new follow-up notes
    if (Array.isArray(result.newFollowupNotes)) {
        for (const note of result.newFollowupNotes) {
            if (note && typeof note === 'string') {
                intake.followupNotes.push(note);
            }
        }
    }

    // Update stage (advance immediately from conclusion → ongoing for next turn)
    const responseStage = result.currentStage || intake.stage;
    const producedConclusion = Boolean(responseStage === 'conclusion' && result.conclusion);
    intake.stage = producedConclusion ? 'ongoing' : responseStage;

    // Track last question asked so TopicStackEngine can interpret short replies ("4", "yes")
    if (result.reply && result.reply.includes('?')) {
        memory.lastQuestionAsked = result.reply;
    }

    // Store LLM response in conversation history
    intake.conversationHistory.push({ role: 'assistant', content: JSON.stringify(result) });

    // Keep conversation history bounded (max 60 messages / 30 turns)
    if (intake.conversationHistory.length > 60) {
        intake.conversationHistory = intake.conversationHistory.slice(-40);
    }

    // ── 6. Handle conclusion ──────────────────────────────────────────────
    let conclusion = null;
    let metadata = {
        intent: 'IntakeFlow',
        stage: responseStage,
        slots: { ...intake.slots }
    };

    if (producedConclusion) {
        intake.conclusionCount += 1;
        intake.lastConclusion = result.conclusion;
        conclusion = result.conclusion;

        // Persist anonymized conclusion to shared pattern cache
        writePatternCache(intake.slots, result.conclusion);

        // Best-effort learning log persistence
        try {
            const logEntry = new aiLearningModel({
                userId: String(user?._id || user?.id || 'guest'),
                symptoms: [intake.slots.symptom].filter(Boolean),
                severity: String(intake.slots.severity || ''),
                affectedArea: String(intake.slots.area || ''),
                candidates: conclusion.possibleCategories || []
            });
            logEntry.save().catch(() => {});
        } catch {
            // non-blocking
        }

        metadata.riskBadge = mapUrgencyToBadge(result.conclusion.urgency);
        metadata.urgencyTier = result.conclusion.urgency;
        metadata.recommendedSpecialty = result.conclusion.recommendedSpecialty || 'General Physician';
        metadata.bookingAction = result.conclusion.urgency !== 'low';
        metadata.isUpdate = intake.conclusionCount > 1;

        // Build rich Markdown representation for conclusion card
        const cats = (conclusion.possibleCategories || []).join(' · ');
        let formattedCard = `\n\n---\n### 📋 Clinical Intake Summary\n`;
        formattedCard += `**Commonly Associated With:** ${cats || 'General symptom presentation'}\n`;
        if (conclusion.selfCare) {
            formattedCard += `\n**Self-Care Guidance:**\n${conclusion.selfCare}\n`;
        }
        if (conclusion.seeDoctorIf) {
            formattedCard += `\n**See a Clinician If:**\n${conclusion.seeDoctorIf}\n`;
        }
        formattedCard += `\n**Urgency Level:** ${mapUrgencyToBadge(conclusion.urgency)}\n`;
        if (conclusion.recommendedSpecialty) {
            formattedCard += `**Recommended Specialist:** ${conclusion.recommendedSpecialty}\n`;
        }

        if (result.reply && !result.reply.includes('Clinical Intake Summary')) {
            result.reply = result.reply + formattedCard;
        }

        logger.info(`[IntakeFlow] Conclusion #${intake.conclusionCount}: ${JSON.stringify(conclusion.possibleCategories)} | Urgency: ${conclusion.urgency}`);
    }

    // Also sync key fields back to legacy memory for backward compatibility
    if (intake.slots.symptom) {
        memory.currentSymptoms = memory.currentSymptoms || [];
        if (!memory.currentSymptoms.includes(intake.slots.symptom)) {
            memory.currentSymptoms.push(intake.slots.symptom);
        }
    }
    if (intake.slots.severity) memory.severity = intake.slots.severity;
    if (intake.slots.duration) memory.duration = intake.slots.duration;
    if (intake.slots.area) memory.painLocation = intake.slots.area;

    return {
        reply: result.reply || "Could you tell me a bit more about what you're experiencing?",
        intake,
        conclusion,
        metadata
    };
}

/* ── Helpers ──────────────────────────────────────────────────────────────── */

function mapUrgencyToBadge(urgency) {
    switch (urgency) {
        case 'high': return '🔴 Emergency Care Required';
        case 'moderate': return '🟡 Same-Day Evaluation Recommended';
        case 'low': return '🟢 Self-Care Appropriate';
        default: return '🟢 Self-Care Appropriate';
    }
}
