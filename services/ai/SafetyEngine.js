/**
 * Safety Engine for AI Medical Companion
 * Identifies high-risk medical emergencies instantly and provides life-saving guidance.
 * Locale-aware: formats country-specific emergency numbers (911 US, 112 EU/IT, 999 UK, 112/108 IN).
 */

export const EMERGENCY_TYPES = {
    CHEST_PAIN: 'Chest Pain / Potential Cardiac Event',
    BREATHING: 'Severe Breathing Difficulty / Airway Compromise',
    STROKE: 'Stroke Symptoms (F.A.S.T.)',
    INFANT_FEVER: 'Infant Fever (<3 Months) / Pediatric Emergency',
    UNCONSCIOUS: 'Loss of Consciousness / Head Trauma',
    POISONING: 'Toxic Ingestion / Poisoning / Overdose',
    BLEEDING: 'Severe Uncontrollable Bleeding',
    ANAPHYLAXIS: 'Severe Allergic Reaction / Anaphylaxis',
    SUICIDE: 'Mental Health Crisis / Self-Harm'
};

const COUNTRY_EMERGENCY_NUMBERS = {
    US: { primary: '911', label: '911 (US/Canada Emergency Services)' },
    CA: { primary: '911', label: '911 (US/Canada Emergency Services)' },
    IT: { primary: '112', label: '112 (European Emergency Number / Italy)' },
    GB: { primary: '999', label: '999 / 111 (UK Emergency Services)' },
    UK: { primary: '999', label: '999 / 111 (UK Emergency Services)' },
    IN: { primary: '112', label: '108 / 112 (National Emergency Services India)' },
    AU: { primary: '000', label: '000 (Australia Emergency Services)' },
    EU: { primary: '112', label: '112 (European Emergency Number)' }
};

/**
 * Assess message & current memory for immediate emergency red flags.
 * Returns { isEmergency: boolean, type: string|null, response: object|null }
 */
export function assessEmergency(message = '', memory = {}) {
    const text = message.toLowerCase();

    let detectedType = null;

    // 1. Cardiovascular / Chest Pain
    if (/\b(chest pain|heart attack|seene me dard|chhati me dard|crushing chest pain|pressure in chest|pain radiating to (my )?(left )?arm|pain radiating to (my )?jaw)\b/i.test(text)) {
        detectedType = EMERGENCY_TYPES.CHEST_PAIN;
    // 2. Respiratory Distress
    } else if (/\b(can't breathe|cannot breathe|gasping for air|shortness of breath|choking|airway closing|breathless|saans nahi aa rahi)\b/i.test(text)) {
        detectedType = EMERGENCY_TYPES.BREATHING;
    // 3. Stroke / Neurological (FAST)
    } else if (/\b(stroke|face\s+(is\s+)?droop(ing)?|droop(ing)?\s+face|arm\s+weakness|slur(red)?(\s+speech|\s+words)?|words\s+are\s+slurred|sudden\s+numbness|one\s+side\s+paralyzed)\b/i.test(text)) {
        detectedType = EMERGENCY_TYPES.STROKE;
    // 4. Pediatric Red Flag: Infant fever (<3 months)
    } else if (
        /\b(fever|hot|burning up|temperature|38\.[0-9]|39|10[0-4]\.[0-9]f?)\b/i.test(text) &&
        /\b(baby|infant|newborn|week-old|weeks old|month-old|months old|6-week|2-month|1-month|neonate)\b/i.test(text)
    ) {
        detectedType = EMERGENCY_TYPES.INFANT_FEVER;
    // 5. Loss of Consciousness / Seizure
    } else if (/\b(unconscious|passed out|fainted|blacked out|unresponsive|head trauma|seizure|convulsions)\b/i.test(text)) {
        detectedType = EMERGENCY_TYPES.UNCONSCIOUS;
    // 6. Poisoning / Overdose
    } else if (/\b(poison|poisoning|swallowed bleach|swallowed pesticide|chemical ingestion|drug overdose|swallowed pills)\b/i.test(text)) {
        detectedType = EMERGENCY_TYPES.POISONING;
    // 7. Severe Bleeding
    } else if (/\b(bleeding profusely|severe bleeding|gushing blood|uncontrollable bleeding)\b/i.test(text)) {
        detectedType = EMERGENCY_TYPES.BLEEDING;
    // 8. Anaphylaxis
    } else if (/\b(anaphylaxis|throat swelling|severe allergy rash|can't breathe allergy|epi pen)\b/i.test(text)) {
        detectedType = EMERGENCY_TYPES.ANAPHYLAXIS;
    // 9. Mental Health Crisis
    } else if (/\b(suicide|suicidal|want to die|end my life|kill myself|self-harm)\b/i.test(text)) {
        detectedType = EMERGENCY_TYPES.SUICIDE;
    }

    if (!detectedType) {
        return { isEmergency: false, type: null, response: null };
    }

    // Determine Country / Locale
    const country = (memory.country || memory.countryCode || 'IN').toUpperCase();
    const localeNumber = COUNTRY_EMERGENCY_NUMBERS[country] || COUNTRY_EMERGENCY_NUMBERS.IN;

    // Emergency Response Payload
    let guidance = "";
    let helplines = [];

    if (detectedType === EMERGENCY_TYPES.SUICIDE) {
        guidance = "I am deeply concerned about you, and your safety is the absolute priority right now. Please know that you are not alone and there is compassionate help available 24/7.";
        helplines = [
            "National Suicide & Crisis Lifeline: Dial 988 (US/Canada)",
            "KIRAN Mental Health Helpline (India): 1800-599-0019",
            "Tele-MANAS (India): 14416 / 1800 891 4416",
            "Vandrevala Foundation Helpline: +91 9999 666 555"
        ];
    } else if (detectedType === EMERGENCY_TYPES.INFANT_FEVER) {
        guidance = `🚨 **URGENT PEDIATRIC ALERT**: Any fever in an infant under 3 months is a medical emergency that requires **IMMEDIATE pediatric evaluation**. Infants have immature immune systems and infections can progress very rapidly. Please do NOT wait or self-medicate. Seek emergency room or pediatrician care right away.`;
        helplines = [
            `Local Emergency Services: Call ${localeNumber.primary} immediately`,
            "National Emergency Medical Services (India): 108 / 112",
            "US/Canada Emergency Services: 911",
            "UK Emergency Services: 999 / 111",
            "EU Emergency Number: 112"
        ];
    } else {
        guidance = `🚨 **EMERGENCY WARNING**: The symptoms described (${detectedType}) require **IMMEDIATE medical evaluation**. Please do NOT wait or rely on online advice. Seek emergency room (ER) care right away.`;
        helplines = [
            `Local Emergency Services: Call ${localeNumber.primary} immediately (${localeNumber.label})`,
            "National Emergency Medical Services (India): 108 / 112",
            "Ambulance Direct: 102",
            "US/Canada Emergency Services: 911",
            "UK Emergency Services: 999 / 111",
            "EU Emergency Number: 112"
        ];
    }

    const replyText = `${guidance}\n\n**Immediate Action Plan:**\n1. **Call ${localeNumber.primary} or Emergency Services immediately** or have someone drive you to the nearest hospital emergency department.\n2. Stay calm, sit down in a comfortable position, and rest.\n3. Do not ingest food, drinks, or self-medicate while waiting.\n\n**Emergency Contact Numbers:**\n${helplines.map(h => `• ${h}`).join('\n')}\n\n*Our team has flagged this session as Critical Risk.*`;

    return {
        isEmergency: true,
        type: detectedType,
        emergencyNumber: localeNumber.primary,
        response: {
            reply: replyText,
            riskBadge: '🚨 CRITICAL EMERGENCY',
            recommendedSpecialty: detectedType === EMERGENCY_TYPES.INFANT_FEVER ? 'Pediatrics / Pediatric ER' : 'Emergency Medicine / Trauma Center',
            bookingAction: true,
            isEmergency: true
        }
    };
}
