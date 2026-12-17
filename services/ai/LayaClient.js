/**
 * Laya Decision Client
 *
 * Connects to the local non-autoregressive Laya decision microservice
 * for sub-50ms multilingual intent and emergency classification.
 *
 * Graceful fallback: If the Laya service is not running or takes > 200ms,
 * returns null so IntentEngine.js handles the turn without delay.
 */

import http from 'http';

const LAYA_URL = process.env.LAYA_SERVICE_URL || 'http://127.0.0.1:8005/decide';

export async function queryLayaDecision(messageText = '', timeoutMs = 200) {
    if (!messageText || typeof messageText !== 'string' || !messageText.trim()) {
        return null;
    }

    return new Promise((resolve) => {
        let isResolved = false;

        const timer = setTimeout(() => {
            if (!isResolved) {
                isResolved = true;
                resolve(null);
            }
        }, timeoutMs);

        try {
            const url = new URL(LAYA_URL);
            const payload = JSON.stringify({ text: messageText.trim() });

            const req = http.request({
                hostname: url.hostname,
                port: url.port || 8005,
                path: url.pathname,
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(payload)
                },
                timeout: timeoutMs
            }, (res) => {
                let body = '';
                res.on('data', (chunk) => { body += chunk; });
                res.on('end', () => {
                    clearTimeout(timer);
                    if (!isResolved) {
                        isResolved = true;
                        try {
                            if (res.statusCode === 200) {
                                const parsed = JSON.parse(body);
                                resolve(parsed);
                            } else {
                                resolve(null);
                            }
                        } catch {
                            resolve(null);
                        }
                    }
                });
            });

            req.on('error', () => {
                clearTimeout(timer);
                if (!isResolved) {
                    isResolved = true;
                    resolve(null);
                }
            });

            req.on('timeout', () => {
                req.destroy();
                clearTimeout(timer);
                if (!isResolved) {
                    isResolved = true;
                    resolve(null);
                }
            });

            req.write(payload);
            req.end();
        } catch {
            clearTimeout(timer);
            if (!isResolved) {
                isResolved = true;
                resolve(null);
            }
        }
    });
}
