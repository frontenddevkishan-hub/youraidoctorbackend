import mysql from 'mysql2/promise';
import pg from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const { Pool: PgPool } = pg;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Path to JSON fallback & seed data directory
const DATA_DIR = path.join(__dirname, '..', 'data');

function ensureJsonFiles() {
    if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const files = ['users.json', 'doctors.json', 'appointments.json', 'ai_learning_logs.json'];
    for (const file of files) {
        const filePath = path.join(DATA_DIR, file);
        if (!fs.existsSync(filePath)) {
            fs.writeFileSync(filePath, JSON.stringify([], null, 2));
        }
    }
}

function readSeedFile(filename) {
    try {
        const filePath = path.join(DATA_DIR, filename);
        if (!fs.existsSync(filePath)) return [];
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

// ─── Database State ───────────────────────────────────────────────────────────
let pool = null;
let usingSQL = false;
let activeDialect = null; // 'mysql' | 'postgres' | null
let lastDbError = null;

// CamelCase identifiers used across models that Postgres must keep quoted
const PG_QUOTED_COLS = [
    'hasCompletedOnboarding',
    'healthProfile',
    'familyMembers',
    'emergencyCard',
    'vitalsLog',
    'vaccineSchedules',
    'scannedMedicines',
    'aiChatHistory',
    'userId',
    'docId',
    'slotDate',
    'slotTime',
    'userData',
    'docData',
    'isCompleted',
    'affectedArea',
];

function translateSqlToPostgres(sql) {
    let out = '';
    let idx = 1;
    let inSingle = false;
    for (let i = 0; i < sql.length; i++) {
        const ch = sql[i];
        if (ch === "'") {
            inSingle = !inSingle;
            out += ch;
        } else if (ch === '?' && !inSingle) {
            out += `$${idx++}`;
        } else {
            out += ch;
        }
    }
    for (const col of PG_QUOTED_COLS) {
        out = out.replace(new RegExp(`(?<!")\\b${col}\\b(?!")`, 'g'), `"${col}"`);
    }
    if (/^\s*INSERT\s+INTO\b/i.test(out) && !/\bRETURNING\b/i.test(out)) {
        out = `${out.trim()} RETURNING id`;
    }
    return out;
}

/**
 * Wraps a pg.Pool so models can call `pool.getConnection()` and
 * `const [rows] = await conn.query(sql, vals)` identically to mysql2.
 */
function createPgCompatPool(pgPool) {
    return {
        async getConnection() {
            const client = await pgPool.connect();
            return {
                async query(sql, vals = []) {
                    const pgSql = translateSqlToPostgres(sql);
                    const res = await client.query(pgSql, vals);
                    if (/^\s*INSERT\s+INTO\b/i.test(sql)) {
                        return [{ insertId: res.rows?.[0]?.id ?? null, rowCount: res.rowCount }, res.fields];
                    }
                    return [res.rows || [], res.fields];
                },
                release() {
                    client.release();
                },
            };
        },
        async end() {
            await pgPool.end();
        },
    };
}

// ─── MySQL Schema Setup ───────────────────────────────────────────────────────
async function setupMySQLTables(connection) {
    await connection.query(`
        CREATE TABLE IF NOT EXISTS users (
            id                     INT AUTO_INCREMENT PRIMARY KEY,
            name                   VARCHAR(255) NOT NULL,
            email                  VARCHAR(255) NOT NULL UNIQUE,
            password               TEXT NOT NULL,
            image                  LONGTEXT,
            phone                  VARCHAR(50) DEFAULT '000000000',
            address                TEXT,
            gender                 VARCHAR(50) DEFAULT 'Not Selected',
            dob                    VARCHAR(50) DEFAULT 'Not Selected',
            hasCompletedOnboarding TINYINT(1) DEFAULT 0,
            healthProfile          LONGTEXT,
            familyMembers          LONGTEXT,
            subscription           LONGTEXT,
            emergencyCard          LONGTEXT,
            vitalsLog              LONGTEXT,
            vaccineSchedules       LONGTEXT,
            scannedMedicines       LONGTEXT,
            aiChatHistory          LONGTEXT,
            created_at             BIGINT DEFAULT 0
        )
    `);

    const extraUserCols = [
        'ADD COLUMN hasCompletedOnboarding TINYINT(1) DEFAULT 0',
        'ADD COLUMN healthProfile LONGTEXT',
        'ADD COLUMN familyMembers LONGTEXT',
        'ADD COLUMN subscription LONGTEXT',
        'ADD COLUMN emergencyCard LONGTEXT',
        'ADD COLUMN vitalsLog LONGTEXT',
        'ADD COLUMN vaccineSchedules LONGTEXT',
        'ADD COLUMN scannedMedicines LONGTEXT',
        'ADD COLUMN aiChatHistory LONGTEXT',
    ];
    for (const alter of extraUserCols) {
        try { await connection.query(`ALTER TABLE users ${alter}`); } catch {}
    }

    await connection.query(`
        CREATE TABLE IF NOT EXISTS doctors (
            id           INT AUTO_INCREMENT PRIMARY KEY,
            name         VARCHAR(255) NOT NULL,
            email        VARCHAR(255) NOT NULL UNIQUE,
            password     TEXT NOT NULL,
            image        LONGTEXT,
            speciality   VARCHAR(255),
            degree       VARCHAR(255),
            experience   VARCHAR(255),
            about        TEXT,
            available    TINYINT(1) DEFAULT 1,
            fees         DECIMAL(10,2) DEFAULT 0,
            slots_booked LONGTEXT,
            address      TEXT,
            date         BIGINT DEFAULT 0
        )
    `);

    await connection.query(`
        CREATE TABLE IF NOT EXISTS appointments (
            id           INT AUTO_INCREMENT PRIMARY KEY,
            userId       VARCHAR(50) NOT NULL,
            docId        VARCHAR(50) NOT NULL,
            slotDate     VARCHAR(50) NOT NULL,
            slotTime     VARCHAR(50) NOT NULL,
            userData     LONGTEXT,
            docData      LONGTEXT,
            amount       DECIMAL(10,2) DEFAULT 0,
            date         BIGINT DEFAULT 0,
            cancelled    TINYINT(1) DEFAULT 0,
            payment      TINYINT(1) DEFAULT 0,
            isCompleted  TINYINT(1) DEFAULT 0
        )
    `);

    await connection.query(`
        CREATE TABLE IF NOT EXISTS ai_learning_logs (
            id           INT AUTO_INCREMENT PRIMARY KEY,
            userId       VARCHAR(50),
            symptoms     TEXT,
            severity     VARCHAR(50),
            affectedArea VARCHAR(255),
            candidates   TEXT,
            date         BIGINT DEFAULT 0
        )
    `);
}

// ─── PostgreSQL Schema Setup ──────────────────────────────────────────────────
async function setupPostgresTables(pgPool) {
    await pgPool.query(`
        CREATE TABLE IF NOT EXISTS users (
            id                       SERIAL PRIMARY KEY,
            name                     VARCHAR(255) NOT NULL,
            email                    VARCHAR(255) NOT NULL UNIQUE,
            password                 TEXT NOT NULL,
            image                    TEXT,
            phone                    VARCHAR(50) DEFAULT '000000000',
            address                  TEXT DEFAULT '{"line1":"","line2":""}',
            gender                   VARCHAR(50) DEFAULT 'Not Selected',
            dob                      VARCHAR(50) DEFAULT 'Not Selected',
            "hasCompletedOnboarding" SMALLINT DEFAULT 0,
            "healthProfile"          TEXT DEFAULT '{}',
            "familyMembers"          TEXT DEFAULT '[]',
            subscription             TEXT DEFAULT '{}',
            "emergencyCard"          TEXT DEFAULT '{}',
            "vitalsLog"              TEXT DEFAULT '[]',
            "vaccineSchedules"       TEXT DEFAULT '[]',
            "scannedMedicines"       TEXT DEFAULT '[]',
            "aiChatHistory"          TEXT DEFAULT '[]',
            created_at               BIGINT DEFAULT 0
        )
    `);

    await pgPool.query(`
        CREATE TABLE IF NOT EXISTS doctors (
            id           SERIAL PRIMARY KEY,
            name         VARCHAR(255) NOT NULL,
            email        VARCHAR(255) NOT NULL UNIQUE,
            password     TEXT NOT NULL,
            image        TEXT,
            speciality   VARCHAR(255),
            degree       VARCHAR(255),
            experience   VARCHAR(255),
            about        TEXT,
            available    SMALLINT DEFAULT 1,
            fees         NUMERIC(10,2) DEFAULT 0,
            slots_booked TEXT DEFAULT '{}',
            address      TEXT DEFAULT '{}',
            date         BIGINT DEFAULT 0
        )
    `);

    await pgPool.query(`
        CREATE TABLE IF NOT EXISTS appointments (
            id            SERIAL PRIMARY KEY,
            "userId"      VARCHAR(50) NOT NULL,
            "docId"       VARCHAR(50) NOT NULL,
            "slotDate"    VARCHAR(50) NOT NULL,
            "slotTime"    VARCHAR(50) NOT NULL,
            "userData"    TEXT,
            "docData"     TEXT,
            amount        NUMERIC(10,2) DEFAULT 0,
            date          BIGINT DEFAULT 0,
            cancelled     SMALLINT DEFAULT 0,
            payment       SMALLINT DEFAULT 0,
            "isCompleted" SMALLINT DEFAULT 0
        )
    `);

    await pgPool.query(`
        CREATE TABLE IF NOT EXISTS ai_learning_logs (
            id             SERIAL PRIMARY KEY,
            "userId"       VARCHAR(50),
            symptoms       TEXT,
            severity       VARCHAR(50),
            "affectedArea" VARCHAR(255),
            candidates     TEXT,
            date           BIGINT DEFAULT 0
        )
    `);
}

// ─── Idempotent Auto-Seed from data/*.json ────────────────────────────────────
async function seedFromJsonFiles() {
    if (!pool) return;
    const conn = await pool.getConnection();
    try {
        // 1. Seed users (skip duplicates by email)
        const users = readSeedFile('users.json');
        let seededUsers = 0;
        for (const u of users) {
            if (!u?.email || !u?.password) continue;
            const [existing] = await conn.query('SELECT id FROM users WHERE email = ?', [u.email]);
            if (existing.length > 0) continue;
            await conn.query(
                `INSERT INTO users (name, email, password, image, phone, address, gender, dob, hasCompletedOnboarding, healthProfile, familyMembers, subscription, emergencyCard, vitalsLog, vaccineSchedules, scannedMedicines, aiChatHistory, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    u.name || u.email.split('@')[0],
                    u.email,
                    u.password,
                    u.image || '',
                    u.phone || '000000000',
                    JSON.stringify(u.address || { line1: '', line2: '' }),
                    u.gender || 'Not Selected',
                    u.dob || 'Not Selected',
                    u.hasCompletedOnboarding ? 1 : 0,
                    JSON.stringify(u.healthProfile || {}),
                    JSON.stringify(u.familyMembers || []),
                    JSON.stringify(u.subscription || {}),
                    JSON.stringify(u.emergencyCard || {}),
                    JSON.stringify(u.vitalsLog || []),
                    JSON.stringify(u.vaccineSchedules || []),
                    JSON.stringify(u.scannedMedicines || []),
                    JSON.stringify(u.aiChatHistory || []),
                    Number(u.created_at || Date.now()),
                ]
            );
            seededUsers++;
        }

        // 2. Seed doctors (skip duplicates by email)
        const doctors = readSeedFile('doctors.json');
        let seededDoctors = 0;
        for (const d of doctors) {
            if (!d?.email || !d?.password) continue;
            const [existing] = await conn.query('SELECT id FROM doctors WHERE email = ?', [d.email]);
            if (existing.length > 0) continue;
            await conn.query(
                `INSERT INTO doctors (name, email, password, image, speciality, degree, experience, about, available, fees, slots_booked, address, date)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    d.name,
                    d.email,
                    d.password,
                    d.image || '',
                    d.speciality || '',
                    d.degree || '',
                    d.experience || '',
                    d.about || '',
                    d.available !== false ? 1 : 0,
                    Number(d.fees || 0),
                    JSON.stringify(d.slots_booked || {}),
                    JSON.stringify(d.address || {}),
                    Number(d.date || Date.now()),
                ]
            );
            seededDoctors++;
        }

        // 3. Seed appointments only when appointments table is empty
        const [apptCountRows] = await conn.query('SELECT COUNT(*) AS cnt FROM appointments');
        const apptCount = Number(apptCountRows?.[0]?.cnt || 0);
        let seededAppts = 0;
        if (apptCount === 0) {
            for (const a of readSeedFile('appointments.json')) {
                if (!a?.userId || !a?.docId) continue;
                await conn.query(
                    `INSERT INTO appointments (userId, docId, slotDate, slotTime, userData, docData, amount, date, cancelled, payment, isCompleted)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        String(a.userId),
                        String(a.docId),
                        String(a.slotDate || ''),
                        String(a.slotTime || ''),
                        JSON.stringify(a.userData || {}),
                        JSON.stringify(a.docData || {}),
                        Number(a.amount || 0),
                        Number(a.date || Date.now()),
                        a.cancelled ? 1 : 0,
                        a.payment ? 1 : 0,
                        a.isCompleted ? 1 : 0,
                    ]
                );
                seededAppts++;
            }
        }

        // 4. Seed ai_learning_logs only when table is empty
        const [logCountRows] = await conn.query('SELECT COUNT(*) AS cnt FROM ai_learning_logs');
        const logCount = Number(logCountRows?.[0]?.cnt || 0);
        let seededLogs = 0;
        if (logCount === 0) {
            for (const l of readSeedFile('ai_learning_logs.json')) {
                await conn.query(
                    `INSERT INTO ai_learning_logs (userId, symptoms, severity, affectedArea, candidates, date)
                     VALUES (?, ?, ?, ?, ?, ?)`,
                    [
                        String(l.userId || ''),
                        JSON.stringify(l.symptoms || []),
                        String(l.severity || ''),
                        String(l.affectedArea || ''),
                        JSON.stringify(l.candidates || []),
                        Number(l.date || Date.now()),
                    ]
                );
                seededLogs++;
            }
        }

        if (seededUsers || seededDoctors || seededAppts || seededLogs) {
            console.log(`✅ Auto-Seed Complete (users:+${seededUsers}, doctors:+${seededDoctors}, appointments:+${seededAppts}, ai_logs:+${seededLogs})`);
        } else {
            console.log('✅ SQL database already up to date (auto-seed skipped existing records)');
        }
    } catch (seedErr) {
        console.warn('⚠️  Auto-seed warning:', seedErr.message);
    } finally {
        conn.release();
    }
}

// ─── Connect Function ─────────────────────────────────────────────────────────
const connectDB = async () => {
    ensureJsonFiles();

    const host = process.env.MYSQL_HOST || process.env.DB_HOST || process.env.PGHOST || '';
    const port = Number(process.env.MYSQL_PORT || process.env.DB_PORT || process.env.PGPORT || 3306);
    const socketPath = process.env.MYSQL_SOCKET_PATH || '';
    const databaseUrl = process.env.DATABASE_URL || '';

    if (!host && !socketPath && !databaseUrl) {
        console.log('⚠️  No SQL credentials found in .env — using JSON file fallback');
        usingSQL = false;
        activeDialect = null;
        return;
    }

    const usePostgres =
        process.env.DB_DIALECT === 'postgres' ||
        databaseUrl.startsWith('postgres') ||
        port === 5432 ||
        Boolean(process.env.PGHOST);

    if (usePostgres) {
        try {
            const disableSsl =
                process.env.PGSSLMODE === 'disable' ||
                process.env.DB_SSL === 'false' ||
                Boolean(socketPath);
            const sslOption = disableSsl ? false : { rejectUnauthorized: false };
            const basePgConfig = databaseUrl
                ? { connectionString: databaseUrl, ssl: sslOption }
                : {
                    host: socketPath || host,
                    port,
                    user: process.env.MYSQL_USER || process.env.DB_USER || process.env.PGUSER || 'postgres',
                    password: process.env.MYSQL_PASSWORD || process.env.DB_PASSWORD || process.env.PGPASSWORD || '',
                    database: process.env.MYSQL_DATABASE || process.env.DB_NAME || process.env.PGDATABASE || 'youraidoctor',
                    ssl: sslOption,
                    connectionTimeoutMillis: 6000,
                };

            let pgPool = new PgPool(basePgConfig);
            let client;
            try {
                client = await pgPool.connect();
            } catch (sslErr) {
                if (!disableSsl && /does not support SSL/i.test(sslErr.message || '')) {
                    await pgPool.end().catch(() => {});
                    pgPool = new PgPool({ ...basePgConfig, ssl: false });
                    client = await pgPool.connect();
                } else {
                    throw sslErr;
                }
            }
            client.release();

            console.log('✅ PostgreSQL Connected Successfully');
            await setupPostgresTables(pgPool);
            console.log('✅ PostgreSQL Tables Ready');

            pool = createPgCompatPool(pgPool);
            usingSQL = true;
            activeDialect = 'postgres';
            lastDbError = null;

            if (String(process.env.AUTO_MIGRATE_AND_SEED || '').toLowerCase() === 'true') {
                await seedFromJsonFiles();
            }
            return;
        } catch (error) {
            console.error('❌ PostgreSQL connection failed:', error.message);
            console.log('⚠️  Falling back to JSON file storage');
            pool = null;
            usingSQL = false;
            activeDialect = null;
            lastDbError = error.message;
            return;
        }
    }

    try {
        const poolConfig = {
            user:             process.env.MYSQL_USER     || process.env.DB_USER     || 'root',
            password:         process.env.MYSQL_PASSWORD || process.env.DB_PASSWORD || '',
            database:         process.env.MYSQL_DATABASE || process.env.DB_NAME     || 'prescripto',
            waitForConnections: true,
            connectionLimit: 10,
            queueLimit: 0,
            connectTimeout: 6000,
        };
        if (socketPath) {
            poolConfig.socketPath = socketPath;
        } else {
            poolConfig.host = host || 'localhost';
            poolConfig.port = port;
        }
        pool = mysql.createPool(poolConfig);

        const connection = await pool.getConnection();
        console.log('✅ MySQL Connected Successfully');
        await setupMySQLTables(connection);
        console.log('✅ MySQL Tables Ready');
        connection.release();
        usingSQL = true;
        activeDialect = 'mysql';
        lastDbError = null;

        if (String(process.env.AUTO_MIGRATE_AND_SEED || '').toLowerCase() === 'true') {
            await seedFromJsonFiles();
        }
    } catch (error) {
        console.error('❌ MySQL connection failed:', error.message);
        console.log('⚠️  Falling back to JSON file storage');
        pool = null;
        usingSQL = false;
        activeDialect = null;
        lastDbError = error.message;
    }
};

export async function checkDatabaseHealth() {
    const start = Date.now();
    if (!usingSQL || !pool) {
        return {
            sqlConnected: false,
            storageMode: 'json-fallback',
            dialect: activeDialect,
            database: process.env.MYSQL_DATABASE || process.env.DB_NAME || null,
            port: Number(process.env.MYSQL_PORT || process.env.DB_PORT || 0) || null,
            latencyMs: Date.now() - start,
            error: lastDbError || 'SQL credentials not configured or connection failed at startup',
        };
    }

    const conn = await pool.getConnection();
    try {
        await conn.query('SELECT 1 AS ok');
        const tables = ['users', 'doctors', 'appointments', 'ai_learning_logs'];
        const counts = {};
        for (const t of tables) {
            try {
                const [rows] = await conn.query(`SELECT COUNT(*) AS cnt FROM ${t}`);
                counts[t] = Number(rows?.[0]?.cnt || 0);
            } catch {
                counts[t] = null;
            }
        }
        return {
            sqlConnected: true,
            storageMode: 'sql',
            dialect: activeDialect,
            database: process.env.MYSQL_DATABASE || process.env.DB_NAME || null,
            port: Number(process.env.MYSQL_PORT || process.env.DB_PORT || 0) || null,
            latencyMs: Date.now() - start,
            counts,
        };
    } catch (err) {
        return {
            sqlConnected: false,
            storageMode: 'json-fallback',
            dialect: activeDialect,
            latencyMs: Date.now() - start,
            error: err.message,
        };
    } finally {
        conn.release();
    }
}

// ─── Exports ──────────────────────────────────────────────────────────────────
export { pool, DATA_DIR, connectDB };
export const isSQL = () => usingSQL;
export const getDialect = () => activeDialect;
