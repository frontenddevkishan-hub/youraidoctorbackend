/**
 * Conversation Director for AI Medical Companion
 * Routes incoming messages through intent detection, safety checks,
 * and specialized branches. Medical symptoms use the Intake Flow Engine
 * (core → followup → conclusion → ongoing).
 */

import { detectLanguage } from './LanguageDetector.js';
import { detectIntent, CONFIDENCE_THRESHOLD, INTENTS } from './IntentEngine.js';
import { isRecoveryCommand, pushTopic, recoverTopic, interpretShortAnswer } from './TopicStackEngine.js';
import { routeMessage, PIPELINES } from './DecisionRouter.js';
import { determineTargetState, transitionState, STATES } from './FlowManager.js';
import { planResponseStrategy, getNextOpeningPhrase } from './ResponsePlanner.js';
import { assessEmergency } from './SafetyEngine.js';
import { generateContent } from './GeminiService.js';
import { processIntakeMessage, createInitialIntakeState } from './IntakeFlowEngine.js';
import { retrieveIntakeRows } from './IntakeDataRetrieval.js';
import { evaluateClinicalEvidence } from './MedicalReasoning.js';
import { generateHealthReport } from './ReportGenerator.js';
import { loadUserSession, saveUserSession } from './SessionManager.js';
import { mapIntelligenceEngine } from './MapIntelligenceEngine.js';
import { queryLayaDecision } from './LayaClient.js';
import { checkPatientMedicationSafety } from './MedicationIntelligenceEngine.js';
import { logger } from './Logger.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const kbPath = path.join(__dirname, '..', '..', 'data', 'healthKnowledgeBase.json');
let knowledgeBase = null;
try {
    knowledgeBase = JSON.parse(fs.readFileSync(kbPath, 'utf8'));
} catch (e) {
    console.error('[ConversationDirector] Failed to load knowledge base:', e.message);
}

// Sanitizer for non-medical replies
function sanitizeReply(reply) {
    if (!reply) return reply;
    let formatted = reply.replace(/\s*•\s*/g, '\n• ').trim();
    formatted = formatted.replace(/\n{3,}/g, '\n\n');
    return formatted;
}

function normalizeLanguageLabel(requestedLang, detectedLangObj) {
    const map = {
        en: 'English',
        hi: 'Hindi',
        mr: 'Marathi',
        es: 'Spanish',
        fr: 'French',
        de: 'German',
        pt: 'Portuguese',
        it: 'Italian',
        ar: 'Arabic',
        zh: 'Chinese',
        ja: 'Japanese',
        ko: 'Korean',
        ur: 'Urdu'
    };
    const detected = detectedLangObj?.language || 'English';
    if (!requestedLang) return detected;
    const raw = String(requestedLang).trim();
    const mapped = map[raw.toLowerCase()] || raw;
    // If client defaults to English ('en'/'English') but user wrote Hinglish/Hindi/Marathi/Spanish, honor user's actual message language
    if (mapped.toLowerCase() === 'english' && detected !== 'English') {
        return detected;
    }
    return mapped;
}

function stripMessageTags(text = '') {
    if (!text || typeof text !== 'string') return '';
    return text
        .replace(/<patient_context>[\s\S]*?<\/patient_context>/gi, '')
        .replace(/<action\b[^>]*\/>/gi, '')
        .trim();
}

function extractActionTag(text = '') {
    if (!text || typeof text !== 'string') return null;
    const match = text.match(/<action\s+([^>]+?)\/>/i);
    if (!match) return null;
    const attrs = match[1];
    const typeMatch = attrs.match(/type="([^"]+)"/i);
    const valMatch = attrs.match(/value="([^"]+)"/i);
    const labelMatch = attrs.match(/label="([^"]+)"/i);
    return typeMatch ? {
        type: typeMatch[1],
        value: valMatch ? valMatch[1] : undefined,
        label: labelMatch ? labelMatch[1] : undefined
    } : null;
}

function buildCleanHistory(messages = [], fallbackUserMessage = '') {
    if (!Array.isArray(messages) || messages.length === 0) {
        return fallbackUserMessage ? [{ role: 'user', content: fallbackUserMessage }] : [];
    }
    const out = [];
    for (const m of messages) {
        if (!m) continue;
        const role = (m.role === 'ai' || m.role === 'assistant' || m.role === 'model' || m.sender === 'ai')
            ? 'assistant'
            : 'user';
        const raw = m.content || m.message || '';
        const cleaned = stripMessageTags(typeof raw === 'string' ? raw : '');
        if (!cleaned) continue;
        out.push({ role, content: cleaned });
    }
    if (out.length === 0 && fallbackUserMessage) {
        out.push({ role: 'user', content: fallbackUserMessage });
    }
    return out.slice(-16);
}

/**
 * Parses embedded <patient_context> blocks sent by web clients or benchmarks.
 */
function extractPatientContext(text = '') {
    if (!text || typeof text !== 'string') return { cleanText: text, context: {} };
    const match = text.match(/<patient_context>([\s\S]*?)<\/patient_context>/i);
    if (!match) return { cleanText: stripMessageTags(text), context: {} };

    const block = match[1];
    const context = {};
    const lines = block.split('\n');
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const eqIdx = trimmed.indexOf('=');
        const colonIdx = trimmed.indexOf(':');
        let splitIdx = -1;
        if (eqIdx !== -1 && colonIdx !== -1) {
            splitIdx = Math.min(eqIdx, colonIdx);
        } else if (eqIdx !== -1) {
            splitIdx = eqIdx;
        } else {
            splitIdx = colonIdx;
        }
        if (splitIdx !== -1) {
            const key = trimmed.slice(0, splitIdx).trim().toLowerCase();
            const val = trimmed.slice(splitIdx + 1).trim();
            if (key === 'allergies' || key === 'allergy') {
                context.allergies = val.split(',').map(s => s.trim()).filter(Boolean);
            } else if (key === 'medications' || key === 'medication' || key === 'meds') {
                context.medications = val.split(',').map(s => s.trim()).filter(Boolean);
            } else if (key === 'conditions' || key === 'condition') {
                context.conditions = val.split(',').map(s => s.trim()).filter(Boolean);
            } else if (key === 'age') {
                context.age = Number(val) || val;
            } else if (key === 'country' || key === 'countrycode') {
                context.country = val.toUpperCase();
            } else {
                context[key] = val;
            }
        }
    }
    const cleanText = stripMessageTags(text);
    return { cleanText, context };
}

export async function processMessage({
    userId,
    message,
    messages = [],
    sessionId = 'session-default',
    language = null,
    countryCode = null,
    healthProfile: overrideProfile = null,
    action = null
}) {
    // 1. Load User Session (scoped by sessionId so multiple chats stay isolated)
    const sessionData = await loadUserSession(userId, sessionId);
    if (!sessionData) {
        throw new Error('User context not found');
    }

    const { user, healthProfile, chatHistory } = sessionData;
    const rootMemory = healthProfile.structuredMemory || {};
    rootMemory.sessions = rootMemory.sessions || {};
    if (!rootMemory.sessions[sessionId]) {
        rootMemory.sessions[sessionId] = {
            intake: null,
            currentSymptoms: [],
            symptomTimeline: '',
            duration: '',
            painLocation: '',
            severity: null,
            fever: false,
            lastQuestionAsked: '',
            conversationStage: 'Greeting',
            topicStack: ['GREETING'],
            activeMedicalAssessment: false
        };
    }
    let memory = rootMemory.sessions[sessionId];

    // 1a. Extract embedded <patient_context> and <action/> from message or history
    const { cleanText, context: embeddedContext } = extractPatientContext(message);
    const parsedAction = action || extractActionTag(message);
    const effectiveMessage = parsedAction?.label || cleanText || stripMessageTags(message) || message;

    if (Array.isArray(messages)) {
        for (const m of messages) {
            const raw = m.content || m.message || '';
            const res = extractPatientContext(raw);
            if (!embeddedContext.allergies && res.context.allergies) embeddedContext.allergies = res.context.allergies;
            if (!embeddedContext.medications && res.context.medications) embeddedContext.medications = res.context.medications;
            if (!embeddedContext.conditions && res.context.conditions) embeddedContext.conditions = res.context.conditions;
            if (!embeddedContext.country && res.context.country) embeddedContext.country = res.context.country;
            if (!embeddedContext.age && res.context.age) embeddedContext.age = res.context.age;
        }
    }

    if (embeddedContext.country || countryCode) {
        memory.country = (embeddedContext.country || countryCode || memory.country || 'IN').toUpperCase();
    }
    if (embeddedContext.age) {
        memory.age = embeddedContext.age;
    }
    if (embeddedContext.conditions) {
        memory.conditions = Array.from(new Set([...(memory.conditions || []), ...embeddedContext.conditions]));
    }

    // 1b. Check if this is the start of a brand new chat session
    const userMsgCount = Array.isArray(messages) ? messages.filter(m => m.role === 'user' || m.role === 'patient' || m.sender === 'user').length : 0;
    const isNewChat = userMsgCount <= 1;

    if (isNewChat) {
        logger.info(`[ConversationDirector] New chat session detected (${userMsgCount} user turns, session=${sessionId}). Resetting intake state.`);
        memory.intake = createInitialIntakeState();
        memory.currentSymptoms = [];
        memory.symptomTimeline = '';
        memory.duration = '';
        memory.painLocation = '';
        memory.severity = null;
        memory.fever = false;
        memory.lastQuestionAsked = '';
        memory.activeMedicalAssessment = false;
    }

    // Unified helper to persist session memory cleanly
    const persistSessionMemory = async (mem) => {
        rootMemory.sessions[sessionId] = mem;
        healthProfile.structuredMemory = {
            ...rootMemory,
            ...mem,
            sessions: rootMemory.sessions
        };
        await saveUserSession(userId, healthProfile, chatHistory);
    };

    // 1c. Medication & Cross-Allergy Safety Sentinel
    const patientAllergies = Array.from(new Set([
        ...(embeddedContext.allergies || []),
        ...(overrideProfile?.allergies || []),
        ...(healthProfile.allergies || user.allergies || rootMemory.allergies || [])
    ]));
    const currentMeds = Array.from(new Set([
        ...(embeddedContext.medications || []),
        ...(overrideProfile?.medications || []),
        ...(healthProfile.medications || rootMemory.currentMedications || [])
    ]));
    const patientContext = {
        name: user.name && user.name !== 'Guest Patient' ? user.name : null,
        age: memory.age || embeddedContext.age || null,
        country: memory.country || countryCode || null,
        allergies: patientAllergies,
        medications: currentMeds,
        conditions: memory.conditions || healthProfile.conditions || []
    };
    const cleanHistory = buildCleanHistory(messages, effectiveMessage);
    const medSafety = checkPatientMedicationSafety({
        userMessage: effectiveMessage,
        currentMedications: currentMeds,
        userAllergies: patientAllergies
    });

    // Priority 0: Critical Allergy Contraindication Intercept
    if (medSafety.criticalAlert) {
        const warningBlock = medSafety.analysis.warnings.join('\n\n');
        const alertReply = `${warningBlock}\n\n**Immediate Clinical Guidance:**\nDue to your documented allergy, taking this medication or related class presents an immediate risk of a severe allergic reaction or anaphylaxis. Please do NOT take this medication. Consult your prescribing physician or pharmacist immediately for a safe, non-cross-reactive alternative.`;

        chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
        chatHistory.push({
            id: 'msg-' + Date.now() + '-ai',
            sessionId,
            sender: 'ai',
            message: alertReply,
            riskBadge: '🚨 CRITICAL ALLERGY CONFLICT',
            urgencyTier: 'CRITICAL',
            timestamp: new Date().toISOString()
        });
        await saveUserSession(userId, healthProfile, chatHistory);

        return {
            reply: alertReply,
            intent: INTENTS.MEDICATION_QUESTION,
            riskBadge: '🚨 CRITICAL ALLERGY CONFLICT',
            urgencyTier: 'CRITICAL'
        };
    }

    // ── First Aid Interceptor ───────────────────────────────────────────
    // Uses word-boundary matching and medical-context exclusion to prevent
    // false positives (e.g. "blood sugar" ≠ cuts/bleeding, "burning when
    // urinating" ≠ thermal burns, "cannot breathe panic attack" ≠ choking).
    const MEDICAL_CONTEXT_EXCLUSIONS = [
        'blood sugar', 'blood pressure', 'blood test', 'blood glucose',
        'blood work', 'blood count', 'blood type', 'high blood',
        'burning sensation', 'burning when', 'burning urination', 'acid reflux',
        'heartburn', 'burning stomach', 'burning chest', 'burning eyes',
        'panic attack', 'anxiety', 'asthma', 'breathing difficulty',
        'shortness of breath', 'wheezing', 'allergic reaction'
    ];

    if (knowledgeBase && knowledgeBase.firstAidGuides) {
        const lowerMessage = effectiveMessage.toLowerCase();
        // Check if message contains medical context that should bypass first-aid
        const hasMedicalContext = MEDICAL_CONTEXT_EXCLUSIONS.some(exc => lowerMessage.includes(exc));

        if (!hasMedicalContext) {
            for (const guide of knowledgeBase.firstAidGuides) {
                const matched = guide.triggerWords.some(tw => {
                    const twLower = tw.toLowerCase();
                    if (twLower.includes(' ')) {
                        return lowerMessage.includes(twLower);
                    }
                    try {
                        return new RegExp(`\\b${twLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lowerMessage);
                    } catch {
                        return lowerMessage.includes(twLower);
                    }
                });
                if (matched) {
                    let firstAidReply = `It sounds like you need **First Aid for ${guide.title}**.\n\n`;
                    firstAidReply += `**Immediate Steps:**\n` + guide.steps.map((step, i) => `${i + 1}. ${step}`).join('\n') + `\n\n`;
                    if (guide.doNot && guide.doNot.length > 0) {
                        firstAidReply += `⚠️ **DO NOT:**\n` + guide.doNot.map(d => `• ${d}`).join('\n') + `\n\n`;
                    }
                    firstAidReply += `_This is first aid advice, please seek professional medical help immediately if the situation is severe._`;

                    chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
                    chatHistory.push({ id: 'msg-' + Date.now() + '-ai', sessionId, sender: 'ai', message: firstAidReply, timestamp: new Date().toISOString() });
                    await persistSessionMemory(memory);

                    return {
                        reply: firstAidReply,
                        intent: 'FirstAid',
                        riskBadge: guide.urgency === 'CRITICAL EMERGENCY' ? '🚨 CRITICAL EMERGENCY' : (guide.urgency === 'MODERATE' ? '⚠️ MODERATE' : guide.urgency),
                        urgencyTier: guide.urgency
                    };
                }
            }
        }
    }

    // 2. Language Detection
    const detectedLang = detectLanguage(effectiveMessage);
    const activeLanguage = normalizeLanguageLabel(language, detectedLang);

    // 2b. Handle explicit doctor_summary card action
    if (parsedAction?.type === 'doctor_summary') {
        const clinical = evaluateClinicalEvidence(memory, '');
        const report = generateHealthReport(memory, user, clinical);
        const summaryPrompt = `You are YourAIDoctor, a caring health companion.
Create a clear, well-structured, human-friendly Doctor Visit Summary in ${activeLanguage} based on this conversation and memory:
Symptoms: ${(memory.currentSymptoms || []).join(', ') || memory.intake?.slots?.symptom || 'Not specified'}
Area: ${memory.intake?.slots?.area || memory.painLocation || 'Not specified'}
Duration: ${memory.intake?.slots?.duration || memory.duration || 'Not specified'}
Severity: ${memory.intake?.slots?.severity || memory.severity || 'Not specified'}
Follow-up notes: ${(memory.intake?.followupNotes || []).join('; ') || 'None'}
Patient context: ${JSON.stringify(patientContext)}
Suggested specialty: ${memory.intake?.lastConclusion?.recommendedSpecialty || clinical.recommendedSpecialty}
Keep it concise so the patient can read or show it directly to a clinician.`;

        let summaryReply = await generateContent(summaryPrompt, cleanHistory);
        if (!summaryReply) {
            summaryReply = `**Doctor Visit Summary**\n• **Main Concern:** ${report.chiefComplaint || 'General consultation'}\n• **Duration / Severity:** ${report.duration || 'Not specified'} / ${report.severity || 'Not specified'}\n• **Suggested Specialist:** ${clinical.recommendedSpecialty}\n\nYou can share this directly with your doctor at your visit.`;
        }
        summaryReply = sanitizeReply(summaryReply);

        chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
        chatHistory.push({ id: 'msg-' + Date.now() + '-ai', sessionId, sender: 'ai', message: summaryReply, timestamp: new Date().toISOString() });
        await persistSessionMemory(memory);

        return {
            reply: summaryReply,
            intent: INTENTS.APPOINTMENT_BOOKING,
            recommendedSpecialty: memory.intake?.lastConclusion?.recommendedSpecialty || clinical.recommendedSpecialty,
            bookingAction: true
        };
    }

    // 3. Intent Detection & Confidence Scoring (with Laya Acceleration)
    let intentResult = detectIntent(effectiveMessage);
    try {
        const layaDecision = await queryLayaDecision(effectiveMessage);
        if (layaDecision) {
            logger.info(`[LayaDecision] Model: ${layaDecision.model || 'laya'} | Intent: ${layaDecision.intent} | isEmergency: ${layaDecision.isEmergency}`);
            if (layaDecision.isEmergency) {
                intentResult.isEmergency = true;
                intentResult.intent = INTENTS.EMERGENCY;
                intentResult.confidence = 0.99;
            } else if (layaDecision.intent && (intentResult.intent === INTENTS.UNKNOWN || intentResult.confidence < 0.75)) {
                intentResult.intent = layaDecision.intent;
                intentResult.confidence = 0.88;
            }
        }
    } catch (layaErr) {
        logger.warn(`[LayaDecision] Fallback to standard intent engine: ${layaErr.message}`);
    }

    // 4. Safety Emergency Intercept (Priority 1)
    const emergencyAssessment = assessEmergency(effectiveMessage, memory);
    if (emergencyAssessment.isEmergency || intentResult.isEmergency) {
        memory.emergencyScore = 10;
        memory.conversationStage = STATES.EMERGENCY_INTERCEPT;

        const emergencyReply = emergencyAssessment.response ? emergencyAssessment.response.reply : `🚨 **EMERGENCY WARNING**: Based on your symptoms, please seek immediate emergency medical care. Call **${emergencyAssessment.emergencyNumber || '911'}** right now or visit the nearest ER.`;

        chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
        chatHistory.push({
            id: 'msg-' + Date.now() + '-ai',
            sessionId,
            sender: 'ai',
            message: emergencyReply,
            riskBadge: '🚨 CRITICAL EMERGENCY',
            recommendedSpecialty: 'Emergency Medicine',
            bookingAction: true,
            mapCommand: { action: 'SHOW_EMERGENCY' },
            timestamp: new Date().toISOString()
        });

        await persistSessionMemory(memory);
        return {
            reply: emergencyReply,
            intent: INTENTS.EMERGENCY,
            riskBadge: '🚨 CRITICAL EMERGENCY',
            recommendedSpecialty: 'Emergency Medicine',
            bookingAction: true,
            mapCommand: { action: 'SHOW_EMERGENCY' }
        };
    }

    // 4b. AI Map Controller & Navigation Command Intercept
    if (intentResult.intent === INTENTS.MAP_NAVIGATION || intentResult.intent === INTENTS.NEARBY_HOSPITAL) {
        const category = intentResult.mapCategory || 'hospitals';
        const specialty = intentResult.mapSpecialty || null;
        const action = intentResult.mapAction || 'SEARCH_FACILITY';

        const mapData = await mapIntelligenceEngine.searchNearbyFacilities({
            lat: 19.0760,
            lng: 72.8777,
            category,
            radiusKm: intentResult.maxRadiusKm || 5,
            specialty
        });

        let reply = `🗺️ **Interactive Medical Map Activated**\n\nI have updated the map view to display nearby **${category.replace('_', ' ')}**${specialty ? ` specializing in **${specialty}**` : ''}.\n\nFound **${mapData.totalFound}** facilities near your current location.`;

        if (action === 'START_NAVIGATION' && mapData.places.length > 0) {
            const top = mapData.places[0];
            reply = `🗺️ **Live Navigation Initialized**\n\nStarting in-app turn-by-turn guidance to **${top.name}** (${top.distanceKm} km away, ~${top.estimatedTimeMin} mins travel time).\n\nI am your active emergency companion and will stay with you until you safely arrive.`;
        } else if (action === 'CANCEL_NAVIGATION') {
            reply = `⏹️ **Navigation Cancelled**\n\nLive route navigation stopped. I'm right here if you need to find another medical facility or have health questions.`;
        }

        chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
        chatHistory.push({
            id: 'msg-' + Date.now() + '-ai',
            sessionId,
            sender: 'ai',
            message: reply,
            mapCommand: {
                action,
                category,
                specialty,
                places: mapData.places
            },
            timestamp: new Date().toISOString()
        });

        await persistSessionMemory(memory);

        return {
            reply,
            intent: intentResult.intent,
            mapCommand: {
                action,
                category,
                specialty,
                places: mapData.places
            }
        };
    }

    // 5. Context Recovery Check & Short-Answer Interpretation
    const isRecovery = isRecoveryCommand(effectiveMessage);
    if (isRecovery) {
        memory = recoverTopic(memory);
    }

    const shortAnswerResult = interpretShortAnswer(effectiveMessage, memory);
    if (shortAnswerResult.isShortAnswer && shortAnswerResult.interpretedData) {
        const { type, value } = shortAnswerResult.interpretedData;
        if (type === 'duration') memory.duration = value;
        if (type === 'severity') memory.severity = value;
        if (type === 'painLocation') memory.painLocation = value;
        if (type === 'fever') memory.fever = value;

        // Force routing to MEDICAL pipeline since this is a follow-up answer
        if (intentResult.intent === INTENTS.UNKNOWN || intentResult.intent === INTENTS.GENERAL_CONVERSATION) {
            intentResult.intent = INTENTS.MEDICAL_SYMPTOMS;
        }

        logger.info(`[TopicStackEngine] Interpreted short answer: ${JSON.stringify(shortAnswerResult.interpretedData)}`);
    }

    // 5.5 Context-Aware Medical Intent Forcing
    // If user has an active intake session (symptom slot filled) and replies with
    // something the intent engine classifies as UNKNOWN, force it to medical.
    const hasActiveIntake = Boolean(memory.intake && memory.intake.slots && memory.intake.slots.symptom);
    const hasActiveSymptoms = Boolean(memory.currentSymptoms && memory.currentSymptoms.length > 0);

    if (intentResult.intent === INTENTS.UNKNOWN && (hasActiveIntake || hasActiveSymptoms)) {
        intentResult.intent = INTENTS.MEDICAL_SYMPTOMS;
        logger.info(`[CognitivePipeline] Forced intent to MEDICAL_SYMPTOMS based on active intake/assessment context.`);
    }

    // 6. Decision Router
    const routeInfo = routeMessage({ intentResult, memory, isRecovery });

    // 7. Flow Manager State Transition
    const targetState = determineTargetState(intentResult, memory);
    transitionState(memory.conversationStage || STATES.GREETING, targetState, routeInfo.reason);
    memory.conversationStage = targetState;

    // 8. Response Planner (for non-medical branches)
    const responsePlan = planResponseStrategy({ pipelineRoute: routeInfo, memory, intentResult });

    // Internal Decision Logging
    logger.info(`[CognitivePipeline] User: "${effectiveMessage}" | Intent: ${intentResult.intent} (${(intentResult.confidence * 100).toFixed(0)}%) | Pipeline: ${routeInfo.pipeline} | Strategy: ${responsePlan.strategy}`);

    const patientSummary = JSON.stringify({
        name: patientContext.name,
        age: patientContext.age,
        country: patientContext.country,
        allergies: patientContext.allergies,
        medications: patientContext.medications,
        conditions: patientContext.conditions,
        activeSymptoms: memory.currentSymptoms,
        intakeSlots: memory.intake?.slots || null
    });

    // ══════════════════════════════════════════════════════════════════════════
    // PIPELINE EXECUTION BRANCHES
    // ══════════════════════════════════════════════════════════════════════════

    // BRANCH A: Off-Topic / Non-Health Redirect (keep conversation strictly health-related)
    if (routeInfo.pipeline === PIPELINES.GENERAL_KNOWLEDGE || routeInfo.pipeline === PIPELINES.OFF_TOPIC) {
        memory = pushTopic(memory, 'GENERAL_KNOWLEDGE', true);

        const hasPendingAssessment = Boolean(hasActiveIntake || hasActiveSymptoms);
        const activeSymptomText = memory.intake?.slots?.symptom || (memory.currentSymptoms || []).join(', ');

        const offTopicPrompt = `
You are YourAIDoctor — a warm, genuine human-sounding personal health companion.
The user asked something outside health & medicine: "${effectiveMessage}".
RULES:
1. Do NOT answer non-health topics (cars, coding, politics, sports, general trivia, etc.).
2. In 1-2 warm, natural sentences in ${activeLanguage}, politely let them know you stay focused on health, symptoms, medications, and wellbeing — without sounding robotic or scolding.
3. ${hasPendingAssessment ? `Gently invite them back to checking on their ${activeSymptomText || 'symptoms'} whenever they're ready.` : 'Ask how they are feeling today or if there is any health concern, symptom, or medication question you can help with.'}
4. NEVER start with "Of course", "Absolutely", "Sure", "I understand".
`.trim();

        let reply = await generateContent(offTopicPrompt, cleanHistory);
        if (!reply) {
            reply = hasPendingAssessment
                ? `I stay focused on health and medical guidance rather than general topics, so I can give you the safest care. Whenever you're ready, we can pick right back up on your ${activeSymptomText || 'symptoms'} — how are you feeling right now?`
                : `I'm here specifically to help with your health, symptoms, medications, and wellbeing rather than general topics. How are you feeling today, or is there anything health-related on your mind?`;
        }
        reply = sanitizeReply(reply);

        chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
        chatHistory.push({ id: 'msg-' + Date.now() + '-ai', sessionId, sender: 'ai', message: reply, timestamp: new Date().toISOString() });

        await persistSessionMemory(memory);

        return { reply, intent: intentResult.intent, isOffTopic: true };
    }

    // BRANCH B: Greeting Handler (natural human warmth)
    if (routeInfo.pipeline === PIPELINES.GREETING) {
        const hasPendingAssessment = Boolean(hasActiveIntake || hasActiveSymptoms);
        const greetingPrompt = `
You are YourAIDoctor — a warm, caring, human-sounding personal health companion.
Respond in ${activeLanguage} to the user's greeting naturally in 1-2 short, friendly sentences like a real person.
Patient context: ${patientSummary}
${hasPendingAssessment ? 'Notice they already started talking about symptoms earlier — warmly check in on how they are feeling now.' : 'Greet them warmly and invite them to share how they are feeling or any health question on their mind.'}
NEVER start with "Of course", "Absolutely", "Sure", "I understand".
`.trim();

        let greetingReply = await generateContent(greetingPrompt, cleanHistory);
        if (!greetingReply) {
            const namePart = patientContext.name ? ` ${patientContext.name}` : '';
            greetingReply = `Hey${namePart}! I'm YourAIDoctor, your personal health companion. How are you feeling today — anything bothering you or any health question on your mind?`;
        }
        greetingReply = sanitizeReply(greetingReply);

        chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
        chatHistory.push({ id: 'msg-' + Date.now() + '-ai', sessionId, sender: 'ai', message: greetingReply, timestamp: new Date().toISOString() });
        await persistSessionMemory(memory);

        return { reply: greetingReply, intent: INTENTS.GREETING };
    }

    // BRANCH C: Goodbye Handler
    if (routeInfo.pipeline === PIPELINES.GOODBYE) {
        const goodbyePrompt = `
You are YourAIDoctor — a warm, caring human health companion.
Respond in ${activeLanguage} in 1-2 warm sentences to the user saying goodbye.
Patient context: ${patientSummary}
Wish them well naturally and remind them to reach back out if symptoms change or they have any health questions.
`.trim();

        let goodbyeReply = await generateContent(goodbyePrompt, cleanHistory);
        if (!goodbyeReply) {
            const namePart = patientContext.name ? `, ${patientContext.name}` : '';
            goodbyeReply = `Take good care${namePart}! Wishing you a smooth recovery — reach out anytime if anything changes or new health questions come up.`;
        }
        goodbyeReply = sanitizeReply(goodbyeReply);

        chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
        chatHistory.push({ id: 'msg-' + Date.now() + '-ai', sessionId, sender: 'ai', message: goodbyeReply, timestamp: new Date().toISOString() });
        await persistSessionMemory(memory);

        return { reply: goodbyeReply, intent: INTENTS.GOODBYE };
    }

    // BRANCH C2: Casual Human Check-ins / Acknowledgments / Ambiguous Inputs
    if (
        routeInfo.pipeline === PIPELINES.GENERAL_CONVERSATION ||
        (routeInfo.pipeline === PIPELINES.UNKNOWN && !hasActiveIntake && !hasActiveSymptoms)
    ) {
        const retrievedRows = retrieveIntakeRows(effectiveMessage);
        const conversationalPrompt = `
You are YourAIDoctor — a warm, empathetic, perceptive human-sounding personal health companion.
Language: ${activeLanguage}.
Patient context: ${patientSummary}
Relevant KB hints (if health-related): ${JSON.stringify(retrievedRows)}

Read what the user just said in context of the conversation: "${effectiveMessage}"
DECIDE SMARTLY:
1. If it's casual human conversation (e.g. "how are you?", "thanks", "ok", "who are you?", "I'm tired"): respond warmly and naturally like a real human in 1-3 sentences, and gently check how they're feeling or offer next help related to their health.
2. If they are subtly describing a health, sleep, energy, mood, digestive, or physical problem in everyday words: identify the possible issue warmly, share 1-2 practical initial suggestions, and ask ONE gentle clarifying question to narrow it down.
3. If they are asking something completely unrelated to health (tech, cars, homework, trivia, coding): do NOT answer the non-health question — warmly explain you focus on health and wellbeing, and steer back to how you can help with their health today.
NEVER start with "Of course", "Absolutely", "Sure", "I understand".
`.trim();

        let reply = await generateContent(conversationalPrompt, cleanHistory);
        if (!reply) {
            reply = `I'm doing well and right here to support you! How are you feeling today — is there any health concern, symptom, or question I can help you figure out?`;
        }
        reply = sanitizeReply(reply);

        if (reply.includes('?')) {
            memory.lastQuestionAsked = reply;
        }

        chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
        chatHistory.push({ id: 'msg-' + Date.now() + '-ai', sessionId, sender: 'ai', message: reply, timestamp: new Date().toISOString() });
        await persistSessionMemory(memory);

        return { reply, intent: intentResult.intent };
    }

    // BRANCH D: Appointment & Specialist Recommendation Handler
    if (routeInfo.pipeline === PIPELINES.APPOINTMENT) {
        const clinical = evaluateClinicalEvidence(memory, '');
        const recommendedSpecialty = memory.intake?.lastConclusion?.recommendedSpecialty || clinical.recommendedSpecialty || 'General Physician';
        const bookingPrompt = `
You are YourAIDoctor — a warm, helpful human health companion.
Language: ${activeLanguage}.
Patient context: ${patientSummary}
Recommended specialist based on context: ${recommendedSpecialty}

The user wants to book an appointment or see a doctor ("${effectiveMessage}").
1. If they already shared symptoms, briefly connect their symptoms to why seeing a **${recommendedSpecialty}** makes sense.
2. Guide them warmly to use the **Appointments** or **Nearby Care** tabs to pick a specialist/clinic, or offer to help them prepare a quick summary for the doctor.
3. If they haven't told you their symptoms yet, ask briefly what's bothering them so you can match them to the right specialist.
Keep it concise (2-4 sentences), natural, and warm. Never start with "Of course", "Absolutely", "Sure", "I understand".
`.trim();

        let bookingReply = await generateContent(bookingPrompt, cleanHistory);
        if (!bookingReply) {
            bookingReply = `Based on what you've shared, seeing a **${recommendedSpecialty}** would be a great next step. You can open **Appointments** or **Nearby Care** in the menu to find available clinics nearby, or tell me a bit more about your symptoms if you'd like help preparing for the visit.`;
        }
        bookingReply = sanitizeReply(bookingReply);

        chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
        chatHistory.push({
            id: 'msg-' + Date.now() + '-ai',
            sessionId,
            sender: 'ai',
            message: bookingReply,
            recommendedSpecialty,
            bookingAction: true,
            timestamp: new Date().toISOString()
        });
        await persistSessionMemory(memory);

        return { reply: bookingReply, intent: intentResult.intent, recommendedSpecialty, bookingAction: true };
    }

    // BRANCH E: Medication Question Handler
    if (routeInfo.pipeline === PIPELINES.MEDICATION) {
        if (medSafety.analysis.warnings.length > 0) {
            const warningBlock = medSafety.analysis.warnings.join('\n\n');
            const medReply = `${warningBlock}\n\n**Clinical Guidance:**\nPlease do not proceed with this medication without direct clearance from your prescribing physician or pharmacist.`;

            chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
            chatHistory.push({
                id: 'msg-' + Date.now() + '-ai',
                sessionId,
                sender: 'ai',
                message: medReply,
                riskBadge: medSafety.criticalAlert ? '🚨 CRITICAL ALLERGY CONFLICT' : '⚠️ MEDICATION WARNING',
                timestamp: new Date().toISOString()
            });
            await persistSessionMemory(memory);

            return {
                reply: medReply,
                intent: INTENTS.MEDICATION_QUESTION,
                riskBadge: medSafety.criticalAlert ? '🚨 CRITICAL ALLERGY CONFLICT' : '⚠️ MEDICATION WARNING'
            };
        }

        const retrievedRows = retrieveIntakeRows(effectiveMessage);
        const medPrompt = `
You are YourAIDoctor — a knowledgeable, warm human health companion.
Language: ${activeLanguage}.
Patient context: ${patientSummary}
Knowledge base hints: ${JSON.stringify(retrievedRows)}

The user asked about medication: "${effectiveMessage}".
1. Talk warmly and clearly like a caring human clinician-friend (never robotic).
2. Check if they have allergies, current meds, or active symptoms in their patient context and tailor your guidance to them.
3. Give clear, safe general guidance (what it's used for, common side effects/interactions to watch for, remind them to follow label/doctor instructions — never invent custom prescriptions), and if helpful ask ONE short clarifying question (like what symptoms they're treating or what else they take) so you can give better guidance.
Keep it concise (3-4 sentences). Never start with "Of course", "Absolutely", "Sure", "I understand".
`.trim();

        let reply = await generateContent(medPrompt, cleanHistory);
        if (!reply) {
            reply = `That's a good medication question to double-check. Always follow the package label or your prescriber's instructions, and watch out for interactions with any other medicines you take — what symptoms are you looking to relieve?`;
        }
        reply = sanitizeReply(reply);

        if (reply.includes('?')) memory.lastQuestionAsked = reply;

        chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
        chatHistory.push({ id: 'msg-' + Date.now() + '-ai', sessionId, sender: 'ai', message: reply, timestamp: new Date().toISOString() });
        await persistSessionMemory(memory);

        return { reply, intent: INTENTS.MEDICATION_QUESTION };
    }

    // BRANCH F: Mental Health / Nutrition / Lifestyle / Disease Education Handlers
    if (
        routeInfo.pipeline === PIPELINES.MENTAL_HEALTH ||
        routeInfo.pipeline === PIPELINES.NUTRITION_LIFESTYLE ||
        routeInfo.pipeline === PIPELINES.DISEASE_EDUCATION
    ) {
        const retrievedRows = retrieveIntakeRows(effectiveMessage);
        const domainPrompt = `
You are YourAIDoctor — a warm, perceptive, human-sounding health & wellness companion.
Language: ${activeLanguage}.
Patient context: ${patientSummary}
Knowledge base hints: ${JSON.stringify(retrievedRows)}

The user shared or asked: "${effectiveMessage}".
1. Speak like a supportive, empathetic human — validate what they're experiencing without clichés.
2. Identify the core health or lifestyle challenge they're facing and give 2-3 practical, realistic, evidence-based suggestions tailored to their situation.
3. End with ONE gentle, relevant follow-up question or proactive next step (like tracking how it affects their sleep/energy or checking in with a clinician if persistent).
Keep it natural and concise (3-5 sentences). Never start with "Of course", "Absolutely", "Sure", "I understand".
`.trim();

        let reply = await generateContent(domainPrompt, cleanHistory);
        if (!reply) {
            reply = `Taking care of your day-to-day wellbeing matters a lot, and small steady changes can make a real difference. What part of this has been bothering you the most lately?`;
        }
        reply = sanitizeReply(reply);

        if (reply.includes('?')) memory.lastQuestionAsked = reply;

        chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
        chatHistory.push({ id: 'msg-' + Date.now() + '-ai', sessionId, sender: 'ai', message: reply, timestamp: new Date().toISOString() });
        await persistSessionMemory(memory);

        return { reply, intent: intentResult.intent };
    }

    // ══════════════════════════════════════════════════════════════════════════
    // BRANCH G: INTAKE TRIAGE FLOW (core → followup → conclusion → ongoing)
    // ══════════════════════════════════════════════════════════════════════════
    memory = pushTopic(memory, 'MEDICAL_SYMPTOMS', false);

    const intakeResult = await processIntakeMessage({
        message: effectiveMessage,
        messages: cleanHistory,
        memory,
        user,
        language: activeLanguage,
        patientContext
    });

    // Update memory with intake state
    memory.intake = intakeResult.intake;
    memory.activeMedicalAssessment = true;

    let finalReply = intakeResult.reply;
    if (medSafety.analysis.warnings.length > 0) {
        finalReply = `${medSafety.analysis.warnings.join('\n\n')}\n\n${finalReply}`;
    }

    // Save Chat History
    chatHistory.push({ id: 'msg-' + Date.now() + '-user', sessionId, sender: 'user', message: effectiveMessage, timestamp: new Date().toISOString() });
    chatHistory.push({
        id: 'msg-' + Date.now() + '-ai',
        sessionId,
        sender: 'ai',
        message: finalReply,
        riskBadge: intakeResult.metadata?.riskBadge || null,
        recommendedSpecialty: intakeResult.metadata?.recommendedSpecialty || null,
        bookingAction: intakeResult.metadata?.bookingAction || false,
        conclusion: intakeResult.conclusion || null,
        intakeStage: intakeResult.intake?.stage || null,
        intakeSlots: intakeResult.intake?.slots || null,
        timestamp: new Date().toISOString()
    });

    await persistSessionMemory(memory);

    return {
        reply: finalReply,
        intent: intentResult.intent,
        riskBadge: intakeResult.metadata?.riskBadge || null,
        urgencyTier: intakeResult.metadata?.urgencyTier || null,
        recommendedSpecialty: intakeResult.metadata?.recommendedSpecialty || null,
        bookingAction: intakeResult.metadata?.bookingAction || false,
        conclusion: intakeResult.conclusion || null,
        intake: {
            stage: intakeResult.intake?.stage || null,
            slots: intakeResult.intake?.slots || null,
            followupNotes: intakeResult.intake?.followupNotes || []
        },
        memory
    };
}
