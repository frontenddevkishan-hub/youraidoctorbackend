/**
 * Medication Intelligence Engine for AI Medical Companion
 * Tracks user-reported medications, detects free-text mentions,
 * cross-checks drug-allergy classes (including cross-sensitivities),
 * and flags severe drug-drug interactions (DDIs).
 */

// ── Drug Class & Cross-Allergy Database ─────────────────────────────────────
export const DRUG_CLASSES = {
    penicillins: {
        name: 'Penicillins (Beta-Lactams)',
        triggers: ['penicillin', 'penicillins', 'pen', 'amoxicillin', 'ampicillin', 'augmentin', 'amoxil', 'amoxi', 'piperacillin', 'tazobactam', 'dicloxacillin', 'oxacillin', 'nafcillin', 'methicillin', 'bicillin'],
        members: ['penicillin', 'amoxicillin', 'ampicillin', 'augmentin', 'amoxil', 'piperacillin', 'tazobactam', 'dicloxacillin', 'oxacillin', 'nafcillin', 'bicillin', 'amoxicillin-clavulanate'],
        relatedClasses: ['cephalosporins'],
        crossSensitivityNote: 'Cephalosporins carry a 1-5% cross-reactivity risk if severe penicillin allergy or anaphylaxis exists.'
    },
    cephalosporins: {
        name: 'Cephalosporins (Beta-Lactams)',
        triggers: ['cephalosporin', 'cephalosporins', 'cephalexin', 'keflex', 'ceftriaxone', 'rocephin', 'cefuroxime', 'cefdinir', 'cefepime', 'cefazolin', 'cefaclor', 'cefotaxime', 'ceftazidime'],
        members: ['cephalexin', 'keflex', 'ceftriaxone', 'rocephin', 'cefuroxime', 'cefdinir', 'cefepime', 'cefazolin', 'cefaclor', 'cefotaxime', 'ceftazidime'],
        relatedClasses: ['penicillins'],
        crossSensitivityNote: 'Cross-reactivity with penicillins can occur due to the shared beta-lactam core.'
    },
    nsaids: {
        name: 'NSAIDs (Nonsteroidal Anti-inflammatory Drugs)',
        triggers: ['nsaid', 'nsaids', 'aspirin', 'ibuprofen', 'advil', 'motrin', 'naproxen', 'aleve', 'diclofenac', 'voltaren', 'celecoxib', 'celebrex', 'indomethacin', 'meloxicam', 'mobic', 'ketorolac', 'toradol', 'piroxicam', 'sulindac', 'mefenamic acid', 'ponstan', 'flurbiprofen', 'etodolac'],
        members: ['aspirin', 'ibuprofen', 'advil', 'motrin', 'naproxen', 'aleve', 'diclofenac', 'voltaren', 'celecoxib', 'celebrex', 'indomethacin', 'meloxicam', 'mobic', 'ketorolac', 'toradol', 'piroxicam', 'sulindac', 'mefenamic acid', 'ponstan'],
        crossSensitivityNote: 'Patients with allergy or bronchospasm to Aspirin/NSAIDs typically cross-react to all non-selective COX inhibitors.'
    },
    sulfonamides: {
        name: 'Sulfonamides (Sulfa drugs)',
        triggers: ['sulfa', 'sulfonamide', 'sulfonamides', 'sulfamethoxazole', 'bactrim', 'septra', 'sulfasalazine', 'silver sulfadiazine', 'silvadene', 'sulfadiazine', 'zonisamide'],
        members: ['sulfamethoxazole', 'bactrim', 'septra', 'sulfasalazine', 'silver sulfadiazine', 'silvadene', 'sulfadiazine', 'zonisamide', 'trimethoprim-sulfamethoxazole'],
        crossSensitivityNote: 'High risk of severe cutaneous adverse reactions across antimicrobial sulfonamides.'
    },
    ace_inhibitors: {
        name: 'ACE Inhibitors',
        triggers: ['ace inhibitor', 'ace inhibitors', 'lisinopril', 'prinivil', 'zestril', 'enalapril', 'vasotec', 'ramipril', 'altace', 'benazepril', 'captopril', 'fosinopril', 'quinapril', 'perindopril'],
        members: ['lisinopril', 'prinivil', 'zestril', 'enalapril', 'vasotec', 'ramipril', 'altace', 'benazepril', 'captopril', 'fosinopril', 'quinapril', 'perindopril'],
        relatedClasses: ['arbs'],
        crossSensitivityNote: 'Prior ACE inhibitor angioedema strongly contraindicates both ACE inhibitors and requires caution with ARBs.'
    },
    arbs: {
        name: 'Angiotensin Receptor Blockers (ARBs)',
        triggers: ['arb', 'arbs', 'losartan', 'cozaar', 'valsartan', 'diovan', 'olmesartan', 'benicar', 'irbesartan', 'avapro', 'telmisartan', 'candesartan'],
        members: ['losartan', 'cozaar', 'valsartan', 'diovan', 'olmesartan', 'benicar', 'irbesartan', 'avapro', 'telmisartan', 'candesartan']
    },
    opioids: {
        name: 'Opioid Analgesics',
        triggers: ['opioid', 'opioids', 'codeine', 'morphine', 'oxycodone', 'percocet', 'oxycontin', 'hydrocodone', 'vicodin', 'norco', 'hydromorphone', 'dilaudid', 'tramadol', 'ultram', 'fentanyl'],
        members: ['codeine', 'morphine', 'oxycodone', 'percocet', 'oxycontin', 'hydrocodone', 'vicodin', 'norco', 'hydromorphone', 'dilaudid', 'tramadol', 'ultram', 'fentanyl']
    },
    macrolides: {
        name: 'Macrolide Antibiotics',
        triggers: ['macrolide', 'macrolides', 'azithromycin', 'zithromax', 'z-pak', 'zpak', 'clarithromycin', 'biaxin', 'erythromycin'],
        members: ['azithromycin', 'zithromax', 'z-pak', 'zpak', 'clarithromycin', 'biaxin', 'erythromycin']
    },
    fluoroquinolones: {
        name: 'Fluoroquinolones',
        triggers: ['fluoroquinolone', 'fluoroquinolones', 'quinolone', 'ciprofloxacin', 'cipro', 'levofloxacin', 'levaquin', 'moxifloxacin', 'avelox', 'ofloxacin'],
        members: ['ciprofloxacin', 'cipro', 'levofloxacin', 'levaquin', 'moxifloxacin', 'avelox', 'ofloxacin']
    },
    statins: {
        name: 'HMG-CoA Reductase Inhibitors (Statins)',
        triggers: ['statin', 'statins', 'atorvastatin', 'lipitor', 'simvastatin', 'zocor', 'rosuvastatin', 'crestor', 'pravastatin', 'pravachol', 'lovastatin'],
        members: ['atorvastatin', 'lipitor', 'simvastatin', 'zocor', 'rosuvastatin', 'crestor', 'pravastatin', 'pravachol', 'lovastatin']
    }
};

// ── Severe Drug-Drug Interactions (DDIs) ────────────────────────────────────
export const CRITICAL_DDI_PAIRS = [
    {
        classA: ['warfarin', 'coumadin', 'eliquis', 'apixaban', 'xarelto', 'rivaroxaban', 'pradaxa', 'dabigatran', 'plavix', 'clopidogrel', 'blood thinner'],
        classB: ['aspirin', 'ibuprofen', 'advil', 'naproxen', 'aleve', 'diclofenac', 'indomethacin', 'meloxicam', 'ketorolac', 'nsaids'],
        severity: 'CRITICAL',
        risk: 'Severe gastrointestinal and systemic bleeding risk',
        guidance: 'Combining blood thinners (anticoagulants/antiplatelets) with NSAIDs significantly elevates dangerous bleeding risk.'
    },
    {
        classA: ['fluoxetine', 'prozac', 'sertraline', 'zoloft', 'escitalopram', 'lexapro', 'citalopram', 'celexa', 'paroxetine', 'paxil', 'venlafaxine', 'effexor', 'duloxetine', 'cymbalta'],
        classB: ['tramadol', 'ultram', 'st johns wort', 'linezolid', 'selegiline', 'phenelzine'],
        severity: 'CRITICAL',
        risk: 'Life-threatening Serotonin Syndrome',
        guidance: 'Co-administration can precipitate hyperthermia, muscle rigidity, and autonomic instability.'
    },
    {
        classA: ['sildenafil', 'viagra', 'tadalafil', 'cialis', 'vardenafil', 'levitra'],
        classB: ['nitroglycerin', 'nitrostat', 'isosorbide', 'imdur', 'isordil', 'nitrate', 'nitrates'],
        severity: 'CRITICAL',
        risk: 'Potentially fatal hypotension (blood pressure drop)',
        guidance: 'Never combine PDE5 inhibitors with nitrates under any circumstance.'
    },
    {
        classA: ['lisinopril', 'enalapril', 'ramipril', 'losartan', 'valsartan'],
        classB: ['spironolactone', 'aldactone', 'eplerenone', 'potassium chloride', 'k-dur', 'potassium supplement'],
        severity: 'HIGH',
        risk: 'Dangerous Hyperkalemia (critically elevated blood potassium)',
        guidance: 'Can trigger cardiac arrhythmias. Serum potassium must be monitored by a physician.'
    },
    {
        classA: ['methotrexate'],
        classB: ['ibuprofen', 'naproxen', 'aspirin', 'diclofenac', 'ketorolac', 'nsaids'],
        severity: 'HIGH',
        risk: 'Severe Methotrexate toxicity',
        guidance: 'NSAIDs reduce renal clearance of methotrexate, risking bone marrow suppression and hepatotoxicity.'
    },
    {
        classA: ['lisinopril', 'prinivil', 'zestril', 'enalapril', 'ramipril', 'benazepril', 'ace inhibitor', 'ace'],
        classB: ['ibuprofen', 'advil', 'motrin', 'naproxen', 'aleve', 'diclofenac', 'indomethacin', 'meloxicam', 'ketorolac', 'nsaids', 'nsaid'],
        severity: 'HIGH',
        risk: 'Reduced antihypertensive efficacy and elevated risk of kidney (renal) impairment',
        guidance: 'Because you take Lisinopril (an ACE inhibitor), taking an NSAID like Ibuprofen involves an important drug interaction: NSAIDs can blunt your blood pressure control and increase stress on your kidneys. Consult your doctor or pharmacist about safer pain relief alternatives (such as acetaminophen/paracetamol).'
    }
];

/**
 * Normalizes drug or allergy names for robust matching.
 */
function normalizeName(str) {
    if (!str || typeof str !== 'string') return '';
    return str.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim();
}

/**
 * Identifies which drug classes match a given drug or allergy term.
 */
function findMatchingClasses(term) {
    const norm = normalizeName(term);
    if (!norm) return [];

    const matches = [];
    for (const [key, def] of Object.entries(DRUG_CLASSES)) {
        const triggers = def.triggers || [];
        const isMatch = triggers.some(t => {
            if (norm === t) return true;
            if (norm.includes(t) && t.length >= 4) return true;
            if (t.includes(norm) && norm.length >= 4) return true;
            return false;
        });
        if (isMatch) {
            matches.push({ key, def });
        }
    }
    return matches;
}

/**
 * Extracts recognized medication names from free-text user messages.
 */
export function extractMedicationsFromText(text = '') {
    if (!text || typeof text !== 'string') return [];
    const lower = text.toLowerCase();
    const found = new Set();

    // Scan through all known members across all drug classes
    for (const def of Object.values(DRUG_CLASSES)) {
        for (const drug of def.members) {
            const regex = new RegExp(`\\b${drug.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'i');
            if (regex.test(lower)) {
                found.add(drug);
            }
        }
    }

    // Scan critical interaction drugs
    for (const pair of CRITICAL_DDI_PAIRS) {
        for (const drug of [...pair.classA, ...pair.classB]) {
            const regex = new RegExp(`\\b${drug.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'i');
            if (regex.test(lower)) {
                found.add(drug);
            }
        }
    }

    return Array.from(found);
}

/**
 * Analyzes a list of medications against user allergies.
 * Detects direct conflicts, cross-sensitivities (e.g. penicillin <-> amoxicillin),
 * and severe drug-drug interactions.
 */
export function analyzeMedications(medicationsList = [], userAllergies = []) {
    const warnings = [];
    const details = [];

    const validAllergies = (userAllergies || []).filter(a => {
        if (!a || typeof a !== 'string') return false;
        const norm = a.trim().toLowerCase();
        return norm !== 'none' && norm !== 'n/a' && norm !== 'no known allergies' && norm !== 'nkda';
    });

    const parsedMeds = (medicationsList || []).map(m => {
        return typeof m === 'string' ? m : (m.name || '');
    }).filter(Boolean);

    // 1. Cross-Check Allergies & Cross-Sensitivities
    if (validAllergies.length > 0 && parsedMeds.length > 0) {
        for (const med of parsedMeds) {
            const medNorm = normalizeName(med);
            const medClasses = findMatchingClasses(medNorm);

            for (const allergy of validAllergies) {
                const allergyNorm = normalizeName(allergy);
                const allergyClasses = findMatchingClasses(allergyNorm);

                // Case A: Exact substring or direct name match
                if (medNorm === allergyNorm || (allergyNorm.length >= 4 && medNorm.includes(allergyNorm))) {
                    const alertMsg = `🚨 CRITICAL ALLERGY CONFLICT: You have a documented allergy to "${allergy}". Medication "${med}" is a direct match and is strictly contraindicated.`;
                    warnings.push(alertMsg);
                    details.push({
                        type: 'DIRECT_ALLERGY_CONFLICT',
                        severity: 'CRITICAL',
                        medication: med,
                        allergy,
                        message: alertMsg
                    });
                    continue;
                }

                // Case B: Same Drug Class (e.g. Allergy: Penicillin, Med: Augmentin or Amoxicillin)
                for (const mc of medClasses) {
                    for (const ac of allergyClasses) {
                        if (mc.key === ac.key) {
                            const alertMsg = `🚨 CRITICAL ALLERGY CONFLICT: Reported allergy to "${allergy}" conflicts with "${med}". Both belong to the ${mc.def.name} drug class. Do not take without immediate doctor clearance.`;
                            warnings.push(alertMsg);
                            details.push({
                                type: 'CLASS_CROSS_ALLERGY',
                                severity: 'CRITICAL',
                                medication: med,
                                allergy,
                                drugClass: mc.def.name,
                                message: alertMsg
                            });
                        } else if (mc.def.relatedClasses && mc.def.relatedClasses.includes(ac.key)) {
                            // Case C: Related class cross-sensitivity (e.g. Penicillin allergy vs Cephalosporins)
                            const alertMsg = `⚠️ CAUTION (Cross-Sensitivity Risk): Reported allergy to "${allergy}" has documented cross-reactivity with "${med}" (${mc.def.name}). ${mc.def.crossSensitivityNote || 'Seek pharmacist or physician guidance before use.'}`;
                            warnings.push(alertMsg);
                            details.push({
                                type: 'RELATED_CLASS_CROSS_SENSITIVITY',
                                severity: 'HIGH',
                                medication: med,
                                allergy,
                                note: mc.def.crossSensitivityNote,
                                message: alertMsg
                            });
                        }
                    }
                }
            }
        }
    }

    // 2. Cross-Check Severe Drug-Drug Interactions (DDIs)
    if (parsedMeds.length >= 2) {
        for (let i = 0; i < parsedMeds.length; i++) {
            for (let j = i + 1; j < parsedMeds.length; j++) {
                const medA = normalizeName(parsedMeds[i]);
                const medB = normalizeName(parsedMeds[j]);

                for (const pair of CRITICAL_DDI_PAIRS) {
                    const matchAtoA = pair.classA.some(t => medA.includes(t));
                    const matchBtoB = pair.classB.some(t => medB.includes(t));
                    const matchAtoB = pair.classA.some(t => medB.includes(t));
                    const matchBtoA = pair.classB.some(t => medA.includes(t));

                    if ((matchAtoA && matchBtoB) || (matchAtoB && matchBtoA)) {
                        const ddiMsg = `🚨 DRUG INTERACTION ALERT (${pair.severity}): Potential conflict between "${parsedMeds[i]}" and "${parsedMeds[j]}". Risk: ${pair.risk}. ${pair.guidance}`;
                        warnings.push(ddiMsg);
                        details.push({
                            type: 'DRUG_DRUG_INTERACTION',
                            severity: pair.severity,
                            medications: [parsedMeds[i], parsedMeds[j]],
                            risk: pair.risk,
                            guidance: pair.guidance,
                            message: ddiMsg
                        });
                    }
                }
            }
        }
    }

    // Deduplicate warnings
    const uniqueWarnings = Array.from(new Set(warnings));

    return {
        warnings: uniqueWarnings,
        details,
        safeStatus: uniqueWarnings.length === 0,
        hasCriticalConflict: details.some(d => d.severity === 'CRITICAL')
    };
}

/**
 * End-to-end patient medication safety check that examines
 * both current profile medications and newly mentioned medications in user text.
 */
export function checkPatientMedicationSafety({
    userMessage = '',
    currentMedications = [],
    userAllergies = []
}) {
    // Extract any medications mentioned in user text
    const textMeds = extractMedicationsFromText(userMessage);

    // Combine existing medications with extracted mentions
    const allMeds = Array.from(new Set([
        ...(currentMedications || []),
        ...textMeds
    ]));

    const analysis = analyzeMedications(allMeds, userAllergies);

    return {
        extractedFromMessage: textMeds,
        allMedicationsChecked: allMeds,
        analysis,
        isSafe: analysis.safeStatus,
        criticalAlert: analysis.hasCriticalConflict
    };
}
