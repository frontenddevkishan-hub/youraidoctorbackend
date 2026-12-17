/**
 * Intake Data Retrieval Engine
 * Loads and searches across all local data sources to provide structured
 * clinical context rows for the intake flow LLM prompt.
 *
 * Data sources:
 *   1. healthKnowledgeBase.json → symptomsMatrix (conditions, urgency, specialty)
 *   2. AI_Doctor_Cleaned.json  → disease/symptom/severity rows
 *   3. medical_dataset.json + full_medical_dataset.jsonl → QA pairs
 */

import fs from 'fs';
import path from 'path';

const dataDir = path.join(process.cwd(), 'data');

/* ── Lazy-loaded caches ────────────────────────────────────────────────────── */

let kbCache = null;
let cleanedDataCache = null;
let qaCache = null;

function loadKnowledgeBase() {
    if (kbCache) return kbCache;
    try {
        const raw = fs.readFileSync(path.join(dataDir, 'healthKnowledgeBase.json'), 'utf8');
        kbCache = JSON.parse(raw);
    } catch (e) {
        console.warn('[IntakeDataRetrieval] healthKnowledgeBase.json not found or invalid:', e.message);
        kbCache = { symptomsMatrix: [], firstAidGuides: [] };
    }
    return kbCache;
}

function loadCleanedDataset() {
    if (cleanedDataCache) return cleanedDataCache;
    try {
        const raw = fs.readFileSync(path.join(dataDir, 'AI_Doctor_Cleaned.json'), 'utf8');
        cleanedDataCache = JSON.parse(raw);
    } catch (e) {
        console.warn('[IntakeDataRetrieval] AI_Doctor_Cleaned.json not found:', e.message);
        cleanedDataCache = [];
    }
    return cleanedDataCache;
}

function loadQAPairs() {
    if (qaCache) return qaCache;
    qaCache = [];

    // Try full_medical_dataset.jsonl first (larger)
    const jsonlPath = path.join(dataDir, 'full_medical_dataset.jsonl');
    const jsonPath = path.join(dataDir, 'medical_dataset.json');

    try {
        if (fs.existsSync(jsonlPath)) {
            const lines = fs.readFileSync(jsonlPath, 'utf8').split('\n').filter(l => l.trim());
            qaCache = lines.slice(0, 800).map(line => {
                try { return JSON.parse(line); } catch { return null; }
            }).filter(Boolean);
        } else if (fs.existsSync(jsonPath)) {
            const data = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
            qaCache = (data.qaPairs || []).map(qa => ({
                input: qa.patientQuery || '',
                output: qa.doctorResponse || ''
            }));
        }
    } catch (e) {
        console.warn('[IntakeDataRetrieval] QA dataset load failed:', e.message);
    }
    return qaCache;
}

/* ── Public retrieval functions ────────────────────────────────────────────── */

/**
 * Retrieves structured rows matching the user's described symptom.
 * Returns an array of objects the LLM can reason over.
 */
export function retrieveIntakeRows(symptomText) {
    if (!symptomText) return [];
    const lower = symptomText.toLowerCase();
    const rows = [];

    // 1. Match symptomsMatrix from healthKnowledgeBase.json
    const kb = loadKnowledgeBase();
    if (kb.symptomsMatrix) {
        for (const entry of kb.symptomsMatrix) {
            const keywords = entry.keywords || [];
            if (keywords.some(kw => lower.includes(kw.toLowerCase()))) {
                rows.push({
                    source: 'symptomsMatrix',
                    category: entry.category,
                    possibleConditions: entry.possibleConditions || [],
                    urgency: entry.urgency || 'UNKNOWN',
                    precaution: entry.precaution || '',
                    specialty: entry.specialty || 'General Physician',
                    askFor: [
                        entry.englishQuestion || ''
                    ].filter(Boolean)
                });
            }
        }
    }

    // 2. Match AI_Doctor_Cleaned.json — disease/symptom entries
    const cleaned = loadCleanedDataset();
    let matchCount = 0;
    for (const entry of cleaned) {
        if (matchCount >= 5) break;
        const symptomField = (entry.Symptom || '').toLowerCase();
        const categoryField = (entry.Category || '').toLowerCase();
        const diseaseField = (entry.Disease || '').toLowerCase();

        if (
            (symptomField && lower.includes(symptomField.slice(0, 15))) ||
            lower.split(/\s+/).some(word => word.length > 3 && symptomField.includes(word)) ||
            lower.split(/\s+/).some(word => word.length > 3 && diseaseField.includes(word))
        ) {
            rows.push({
                source: 'cleanedDataset',
                category: entry.Category || '',
                disease: entry.Disease || '',
                affectedArea: entry['Affected Area'] || '',
                symptom: entry.Symptom || '',
                severity: entry.Severity || ''
            });
            matchCount++;
        }
    }

    // 3. Match QA pairs for clinical guidance snippets
    const qaPairs = loadQAPairs();
    let qaCount = 0;
    for (const qa of qaPairs) {
        if (qaCount >= 2) break;
        const inputStr = (qa.input || qa.question || qa.instruction || qa.patientQuery || '').toLowerCase();
        if (inputStr && lower.split(/\s+/).some(word => word.length > 3 && inputStr.includes(word))) {
            const outputStr = qa.output || qa.answer || qa.response || qa.doctorResponse || '';
            if (outputStr) {
                rows.push({
                    source: 'qaDataset',
                    query: (qa.input || qa.question || qa.instruction || qa.patientQuery || '').substring(0, 120),
                    clinicalGuidance: outputStr.substring(0, 400)
                });
                qaCount++;
            }
        }
    }

    // Cap total retrieved rows to max 3 to keep prompt token size small
    return rows.slice(0, 3);
}

/**
 * Returns first-aid guide if matched, or null.
 * Uses word-boundary matching for single-word triggers to prevent
 * false positives (e.g. "blood" shouldn't match "blood sugar").
 * Multi-word phrases use substring matching since they're inherently specific.
 */
export function matchFirstAid(messageText) {
    if (!messageText) return null;
    const kb = loadKnowledgeBase();
    if (!kb.firstAidGuides) return null;

    const lower = messageText.toLowerCase();
    for (const guide of kb.firstAidGuides) {
        if (guide.triggerWords && guide.triggerWords.some(tw => {
            const twLower = tw.toLowerCase();
            // Multi-word triggers: use substring match (they're already specific)
            if (twLower.includes(' ')) {
                return lower.includes(twLower);
            }
            // Single-word triggers: use word-boundary regex to avoid partial matches
            try {
                const regex = new RegExp(`\\b${twLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
                return regex.test(lower);
            } catch {
                return lower.includes(twLower);
            }
        })) {
            return guide;
        }
    }
    return null;
}
