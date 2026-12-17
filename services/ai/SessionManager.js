/**
 * Session Manager for AI Medical Companion
 * Handles retrieval and persistence of user session state and memory in database
 * with fallback support for guest sessions.
 */

import userModel from '../../models/userModel.js';
import { createInitialMemory } from './MemoryEngine.js';

const guestSessionStore = new Map();

function getGuestSession(id = 'guest_123') {
    if (guestSessionStore.has(id)) {
        return guestSessionStore.get(id);
    }
    const newSession = {
        user: { _id: id, name: 'Guest Patient', phone: 'Emergency Services (108/112)' },
        healthProfile: { structuredMemory: createInitialMemory() },
        structuredMemory: createInitialMemory(),
        chatHistory: []
    };
    guestSessionStore.set(id, newSession);
    return newSession;
}

export async function loadUserSession(userId, sessionId = null) {
    if (!userId) return getGuestSession();
    try {
        const user = await userModel.findById(userId).select('-password');
        if (!user) return getGuestSession(userId);

        const healthProfile = user.healthProfile || {};
        const structuredMemory = healthProfile.structuredMemory || createInitialMemory();

        if (sessionId) {
            structuredMemory.sessions = structuredMemory.sessions || {};
            if (!structuredMemory.sessions[sessionId]) {
                structuredMemory.sessions[sessionId] = {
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
        }

        return {
            user,
            healthProfile,
            structuredMemory,
            chatHistory: user.aiChatHistory || []
        };
    } catch (err) {
        return getGuestSession(userId);
    }
}

export async function saveUserSession(userId, updatedHealthProfile, updatedChatHistory) {
    if (!userId || String(userId).startsWith('guest_') || String(userId).startsWith('test-')) {
        const guestId = userId || 'guest_123';
        const session = guestSessionStore.get(guestId) || getGuestSession(guestId);
        session.healthProfile = updatedHealthProfile;
        session.structuredMemory = updatedHealthProfile.structuredMemory;
        session.chatHistory = updatedChatHistory;
        guestSessionStore.set(guestId, session);
        return true;
    }
    try {
        await userModel.findByIdAndUpdate(userId, {
            healthProfile: updatedHealthProfile,
            aiChatHistory: updatedChatHistory
        });
        return true;
    } catch (err) {
        return false;
    }
}
