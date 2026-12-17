/**
 * aiLearningModel.js  — MySQL + JSON fallback
 * Logs completed chat sessions and symptom check outcomes for AI training and future pattern matching.
 */

import { pool, isSQL } from '../config/database.js';
import { readJson, writeJson, nextId } from './jsonHelper.js';

const FILE = 'ai_learning_logs.json';

// ─── Normalise a row → plain object with string _id ───────────────────────────
function rowToObj(row) {
    if (!row) return null;
    return {
        _id:          String(row.id || row._id),
        userId:       row.userId,
        symptoms:     typeof row.symptoms === 'string' ? JSON.parse(row.symptoms || '[]') : (row.symptoms || []),
        severity:     row.severity || '',
        affectedArea: row.affectedArea || '',
        candidates:   typeof row.candidates === 'string' ? JSON.parse(row.candidates || '[]') : (row.candidates || []),
        date:         row.date || 0
    };
}

// ═══════════════════════════════════════════════════════════════════════════════
// MySQL implementations
// ═══════════════════════════════════════════════════════════════════════════════

async function sqlFind(filter = {}) {
    const conn = await pool.getConnection();
    try {
        const keys = Object.keys(filter);
        let sql = 'SELECT * FROM ai_learning_logs';
        const vals = [];
        if (keys.length) {
            sql += ' WHERE ' + keys.map(k => `${k} = ?`).join(' AND ');
            vals.push(...Object.values(filter));
        }
        const [rows] = await conn.query(sql, vals);
        return rows.map(rowToObj);
    } finally { conn.release(); }
}

async function sqlInsert(data) {
    const conn = await pool.getConnection();
    try {
        const [result] = await conn.query(
            `INSERT INTO ai_learning_logs (userId, symptoms, severity, affectedArea, candidates, date)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
                data.userId || '',
                JSON.stringify(data.symptoms || []),
                data.severity || '',
                data.affectedArea || '',
                JSON.stringify(data.candidates || []),
                Date.now()
            ]
        );
        return { _id: String(result.insertId), ...data };
    } finally { conn.release(); }
}

// ═══════════════════════════════════════════════════════════════════════════════
// JSON fallback implementations
// ═══════════════════════════════════════════════════════════════════════════════

function jsonFind(filter = {}) {
    const records = readJson(FILE);
    if (!Object.keys(filter).length) return records;
    return records.filter(r => Object.entries(filter).every(([k, v]) => r[k] === v));
}

function jsonInsert(data) {
    const records = readJson(FILE);
    const _id = String(nextId(records));
    const now = Date.now();
    const newRecord = {
        _id,
        userId:       data.userId || '',
        symptoms:     data.symptoms || [],
        severity:     data.severity || '',
        affectedArea: data.affectedArea || '',
        candidates:   data.candidates || [],
        date:         now
    };
    records.push(newRecord);
    writeJson(FILE, records);
    return newRecord;
}

// ═══════════════════════════════════════════════════════════════════════════════
// Model Class
// ═══════════════════════════════════════════════════════════════════════════════

class aiLearningModel {
    constructor(data) {
        this._data = data;
    }

    async save() {
        const result = isSQL()
            ? await sqlInsert(this._data)
            : jsonInsert(this._data);
        this._id = result._id;
        Object.assign(this, result);
        return this;
    }

    // ── Static methods ─────────────────────────────────────────────────────────

    static async find(filter = {}) {
        return isSQL() ? sqlFind(filter) : jsonFind(filter);
    }
}

export default aiLearningModel;
