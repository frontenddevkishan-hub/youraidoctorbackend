/**
 * Differential Reasoning Engine for AI Medical Companion (Phase 3)
 * Synthesizes clinical evidence into ranked differential considerations.
 */

import { matchConditions, getDifferentiatingQuestions } from '../symptomChecker/ConditionMatcher.js';

/**
 * Differential Reasoning Engine for AI Medical Companion
 * Synthesizes clinical evidence into ranked differential considerations
 * using the deep dataset-driven ConditionMatcher.
 */

export function generateDifferentialReasoning(symptoms = [], timeline = '', severity = '', correlatedClusters = [], painLocation = '', extraAnswers = []) {
    if (!symptoms || symptoms.length === 0) {
        return {
            primaryPossibility: { name: 'General Wellness Inquiry', evidence: 'No acute physical symptoms reported.' },
            secondaryPossibilities: [],
            missingDetails: ['Specific symptoms', 'Duration'],
            datasetQuestions: []
        };
    }

    // Call the legacy ConditionMatcher to get real dataset-driven results!
    const matchResult = matchConditions({
        symptoms,
        affectedArea: painLocation,
        severity: severity,
        extraAnswers
    });

    const candidates = matchResult.candidates || [];
    const diffQuestions = getDifferentiatingQuestions(candidates, symptoms);

    let primaryName = 'Primary Clinical Consideration';
    let primaryEvidence = `Reported symptoms with timeline (${timeline || 'onset unspecified'}).`;
    let secondary = [];

    if (candidates.length > 0) {
        const top = candidates[0];
        primaryName = top.condition;
        primaryEvidence = `Strong dataset match (${(top.score * 100).toFixed(0)}% confidence). Typical signs: ${top.symptoms.slice(0, 3).join(', ')}.`;

        for (let i = 1; i < candidates.length; i++) {
            secondary.push({
                name: candidates[i].condition,
                evidence: `Alternative consideration based on symptom overlap.`
            });
        }
    } else {
        // Fallback to basic heuristics if no dataset match
        const primarySym = symptoms[0].toLowerCase();
        if (primarySym.includes('headache')) {
            primaryName = 'Tension-Type Headache or Migraine';
            primaryEvidence = 'Presentation of localized head pain.';
        } else if (primarySym.includes('stomach') || primarySym.includes('pain')) {
            primaryName = 'Functional Dyspepsia / Gastroenteritis';
            primaryEvidence = 'Abdominal discomfort.';
        } else if (primarySym.includes('cough')) {
            primaryName = 'Upper Respiratory Infection';
            primaryEvidence = 'Acute respiratory discomfort.';
        }
    }

    if (correlatedClusters.length > 0 && candidates.length === 0) {
        const topCluster = correlatedClusters[0];
        primaryName = topCluster.name;
        primaryEvidence = `Clinical cluster match: ${topCluster.recommendation}`;
    }

    return {
        primaryPossibility: { name: primaryName, evidence: primaryEvidence },
        secondaryPossibilities: secondary,
        missingDetails: diffQuestions.map(q => q.symptom),
        datasetQuestions: diffQuestions.map(q => q.question)
    };
}
