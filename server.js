"use strict";

/* ============================================================
   BMJ SERVICE
   BACKEND NODE.JS / EXPRESS / POSTGRESQL
   NOUVEAU BACKEND : https://back-end-12027.onrender.com
   NOUVELLE BASE    : musiwa2027
   ============================================================ */

const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const { Pool } = require("pg");

const app = express();

const PORT = Number(process.env.PORT) || 10000;

const DATABASE_URL = String(
    process.env.DATABASE_URL ||
    "postgresql://musiwa2027_user:Q2xT2x1KXiHBf0WJXceYc4lXuDrwUOpS@dpg-dcqap80473hc73afdaog-a.oregon-postgres.render.com/musiwa2027"
).trim();

const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || "admin@bmjservice.com").trim().toLowerCase();
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || "admin123");
const REGISTER_PAGE_URL = process.env.REGISTER_PAGE_URL || "inscription.html";

const EMAILS_UTILISATEURS_100 = [
    "celestine@gmail.com",
    "mussiwajustin@gmail.com",
    "justinmussiwa@gmail.com"
];

const EMAILS_RECREATION_COMPTE = [
    "mussiwajustin@gmail.com",
    "justinmussiwa@gmail.com",
    "celestine@gmail.com"
];

const PROGRESSION_INTERVALLE = 24 * 60 * 60 * 1000;
const PROGRESSION_MIN = 1;
const PROGRESSION_MAX = 5;

const adminTokens = new Map();
let dbReady = false;
let progressionJobRunning = false;
let surveyDatabaseReady = false;
let surveyDatabasePromise = null;

app.use(
    cors({
        origin: true,
        credentials: true,
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization", "Accept", "x-admin-token", "x-user-id"]
    })
);
app.options("*", cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

if (!DATABASE_URL) {
    console.error("[DATABASE] ERREUR : DATABASE_URL est absente.");
}

const pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000
});

pool.on("error", (error) => {
    console.error("[DATABASE] Erreur pool PostgreSQL :", error.message);
});

/* ============================================================
   HELPERS
============================================================ */

function clean(value) {
    return value === undefined || value === null ? "" : String(value).trim();
}

function safeNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

function booleanValue(value) {
    return (
        value === true ||
        value === 1 ||
        value === "1" ||
        String(value).toLowerCase() === "true"
    );
}

function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(email));
}

function hashPassword(password) {
    return crypto.createHash("sha256").update(String(password)).digest("hex");
}

function createToken() {
    return crypto.randomBytes(32).toString("hex");
}

function tokenHash(token) {
    return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function normalizeProgression(value, fallback = 10) {
    const number = Number.parseInt(value, 10);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(100, Math.max(0, number));
}

function randomProgression() {
    return Math.floor(Math.random() * (PROGRESSION_MAX - PROGRESSION_MIN + 1)) + PROGRESSION_MIN;
}

function isSpecial100User(email) {
    return EMAILS_UTILISATEURS_100.includes(clean(email).toLowerCase());
}

function requiresAccountRecreation(email) {
    return EMAILS_RECREATION_COMPTE.includes(clean(email).toLowerCase());
}

function publicUser(user) {
    if (!user) return null;
    const special = isSpecial100User(user.email);
    return {
        id: user.id,
        nom: user.nom,
        sexe: user.sexe,
        email: user.email,
        telephone: user.telephone,
        domaine: user.domaine,
        pays: user.pays,
        ville: user.ville,
        niveau: user.niveau,
        photo: user.photo || "images/user.png",
        progression: special ? 100 : normalizeProgression(user.progression, 10),
        is_premium: special ? true : booleanValue(user.is_premium),
        is_blocked: booleanValue(user.is_blocked),
        certificat_autorise: special ? true : booleanValue(user.certificat_autorise),
        certificat_obtenu: special ? true : booleanValue(user.certificat_obtenu),
        premium_until: user.premium_until,
        last_login: user.last_login,
        created_at: user.created_at
    };
}

function normalizeSmsSubject(v) {
    return clean(v) || "Notification BMJ SERVICE";
}
function normalizeSmsMessage(v) {
    return clean(v);
}
function normalizeSmsPriority(v) {
    const p = clean(v).toLowerCase();
    return ["low", "normal", "high", "urgent"].includes(p) ? p : "normal";
}
function normalizeSmsAudience(v) {
    const a = clean(v).toLowerCase();
    return ["user", "all", "premium", "standard", "admin"].includes(a) ? a : "user";
}
function normalizeSmsData(data = {}) {
    return {
        subject: normalizeSmsSubject(data.subject),
        message: normalizeSmsMessage(data.message),
        priority: normalizeSmsPriority(data.priority),
        audience: normalizeSmsAudience(data.audience),
        recipient_phone: clean(data.recipient_phone)
    };
}
function getMessageUserId(body = {}) {
    const id = Number(body.user_id ?? body.userId ?? body.recipient_user_id);
    return Number.isInteger(id) && id > 0 ? id : null;
}
function normalizeAdminMessageData(body = {}) {
    return {
        subject: normalizeSmsSubject(body.subject),
        message: normalizeSmsMessage(body.message),
        priority: normalizeSmsPriority(body.priority)
    };
}

/* ============================================================
   AUTH ADMIN & USER SMS
============================================================ */

function getAdminToken(req) {
    const authorization = clean(req.headers.authorization);
    if (authorization.toLowerCase().startsWith("bearer ")) {
        return authorization.slice(7).trim();
    }
    return clean(req.headers["x-admin-token"]) || clean(req.query.token);
}

function adminAuth(req, res, next) {
    const token = getAdminToken(req);
    if (!token) {
        return res.status(401).json({ success: false, message: "Token administrateur manquant." });
    }
    const info = adminTokens.get(tokenHash(token));
    if (!info) {
        return res.status(403).json({ success: false, message: "Token administrateur invalide." });
    }
    req.admin = info;
    req.adminToken = token;
    next();
}

function getSmsUserIdFromRequest(req) {
    const possibleId =
        req.body?.user_id ??
        req.body?.userId ??
        req.headers["x-user-id"] ??
        req.headers["x-userid"] ??
        req.headers["x-bmj-user-id"] ??
        req.query?.user_id ??
        req.query?.userId;
    const id = Number(possibleId);
    return Number.isInteger(id) && id > 0 ? id : null;
}

async function getSmsUser(clientOrPool, userId) {
    const res = await clientOrPool.query(
        `SELECT id, nom, email, telephone, photo, domaine, pays, ville, niveau, is_premium, is_blocked, progression
         FROM users WHERE id = $1 LIMIT 1`,
        [userId]
    );
    return res.rows[0] || null;
}

async function userSmsAuth(req, res, next) {
    try {
        const userId = getSmsUserIdFromRequest(req);
        if (!userId) {
            return res.status(401).json({ success: false, message: "Utilisateur non identifié." });
        }
        const user = await getSmsUser(pool, userId);
        if (!user) {
            return res.status(401).json({ success: false, message: "Utilisateur introuvable." });
        }
        if (user.is_blocked) {
            return res.status(403).json({ success: false, message: "Votre compte est bloqué." });
        }
        req.smsUser = user;
        req.smsUserId = user.id;
        next();
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur d'authentification utilisateur." });
    }
}

/* ============================================================
   LOGS & NOTIFICATIONS
============================================================ */

async function logAdminAction(action, details = null, adminId = null) {
    try {
        await pool.query(
            `INSERT INTO admin_activity (admin_id, action, details, created_at)
             VALUES ($1, $2, $3, CURRENT_TIMESTAMP)`,
            [adminId, clean(action), details ? (typeof details === "string" ? details : JSON.stringify(details)) : null]
        );
    } catch (error) {
        console.error("[ADMIN ACTIVITY]", error.message);
    }
}

async function logUserActivity(userId, action, details = null) {
    try {
        await pool.query(
            `INSERT INTO user_activity (user_id, action, details, created_at)
             VALUES ($1, $2, $3, CURRENT_TIMESTAMP)`,
            [userId, clean(action), details ? (typeof details === "string" ? details : JSON.stringify(details)) : null]
        );
    } catch (error) {
        console.error("[USER ACTIVITY]", error.message);
    }
}

async function createNotification(clientOrPool, userId, title, message, type = "info") {
    const db = clientOrPool && typeof clientOrPool.query === "function" ? clientOrPool : pool;
    try {
        await db.query(
            `INSERT INTO notifications (user_id, title, message, type, is_read, created_at)
             VALUES ($1, $2, $3, $4, false, CURRENT_TIMESTAMP)`,
            [userId, clean(title), clean(message), clean(type)]
        );
    } catch (error) {
        console.error("[NOTIFICATION]", error.message);
    }
}

/* ============================================================
   INITIALISATION POSTGRESQL (NOUVELLE BASE musiwa2027)
============================================================ */

async function initDatabase() {
    if (!DATABASE_URL) throw new Error("DATABASE_URL est absente.");

    const client = await pool.connect();
    try {
        await client.query("BEGIN");

        await client.query(`
            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                nom TEXT,
                sexe TEXT,
                email TEXT UNIQUE,
                telephone TEXT,
                domaine TEXT,
                pays TEXT,
                ville TEXT,
                niveau TEXT,
                password TEXT,
                photo TEXT,
                progression INTEGER DEFAULT 10,
                is_premium BOOLEAN DEFAULT false,
                is_blocked BOOLEAN DEFAULT false,
                certificat_autorise BOOLEAN DEFAULT false,
                certificat_obtenu BOOLEAN DEFAULT false,
                premium_until TIMESTAMP NULL,
                last_login TIMESTAMP NULL,
                notes_admin TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                progression_last_updated_at TIMESTAMP NULL
            )
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS screen_recordings (
                id SERIAL PRIMARY KEY,
                user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
                nom TEXT,
                telephone TEXT,
                video_url TEXT,
                file_size TEXT,
                duration TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS demandes_paiement (
                id SERIAL PRIMARY KEY,
                user_id INTEGER,
                email TEXT,
                nom TEXT,
                plan TEXT,
                telephone_paiement TEXT,
                montant NUMERIC(12,2),
                methode TEXT,
                reference_paiement TEXT,
                preuve_paiement TEXT,
                statut TEXT DEFAULT 'pending',
                admin_note TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS admin_activity (
                id SERIAL PRIMARY KEY,
                admin_id INTEGER,
                action TEXT,
                details TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS messages (
                id SERIAL PRIMARY KEY,
                sender_type TEXT,
                sender_id INTEGER,
                recipient_type TEXT,
                recipient_user_id INTEGER,
                audience TEXT,
                subject TEXT,
                message TEXT,
                priority TEXT DEFAULT 'normal',
                is_read BOOLEAN DEFAULT false,
                is_archived BOOLEAN DEFAULT false,
                parent_id INTEGER NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS sms_messages (
                id SERIAL PRIMARY KEY,
                sender_type TEXT,
                sender_id INTEGER,
                recipient_user_id INTEGER,
                subject TEXT,
                message TEXT,
                priority TEXT DEFAULT 'normal',
                audience TEXT DEFAULT 'user',
                is_read BOOLEAN DEFAULT false,
                is_archived BOOLEAN DEFAULT false,
                parent_id INTEGER NULL,
                status TEXT DEFAULT 'sent',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS notifications (
                id SERIAL PRIMARY KEY,
                user_id INTEGER,
                title TEXT,
                message TEXT,
                type TEXT DEFAULT 'info',
                is_read BOOLEAN DEFAULT false,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS certificates (
                id SERIAL PRIMARY KEY,
                user_id INTEGER,
                domaine TEXT,
                titre TEXT,
                certificat_url TEXT,
                certificate_code TEXT,
                is_authorized BOOLEAN DEFAULT true,
                downloaded BOOLEAN DEFAULT false,
                statut TEXT DEFAULT 'pending',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        await client.query(`
            CREATE TABLE IF NOT EXISTS user_activity (
                id SERIAL PRIMARY KEY,
                user_id INTEGER,
                action TEXT,
                details TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        await client.query(`CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_messages_recipient ON messages(recipient_user_id)`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_sms_recipient ON sms_messages(recipient_user_id)`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id)`);

        await client.query("COMMIT");
        dbReady = true;
        console.log("[DATABASE] Tables prêtes sur musiwa2027.");
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

async function seedUsersIfNeeded() {
    const defaultHash = hashPassword("BmjService2026!");
    const priority = [
        ["Celestine Kabongo", "F", "celestine@gmail.com", "+243810000001", "Gestion de Projet", "RDC", "Lubumbashi", "Avancé"],
        ["Justin Mussiwa", "M", "mussiwajustin@gmail.com", "+243810000002", "Administration", "RDC", "Lubumbashi", "Expert"],
        ["Justin Mussiwa (Admin)", "M", "justinmussiwa@gmail.com", "+243810000003", "Direction Technique", "RDC", "Kinshasa", "Expert"]
    ];

    for (const [nom, sexe, email, tel, domaine, pays, ville, niveau] of priority) {
        await pool.query(
            `INSERT INTO users (nom, sexe, email, telephone, domaine, pays, ville, niveau, password, progression, is_premium, certificat_autorise, certificat_obtenu, notes_admin)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,100,TRUE,TRUE,TRUE,'COMPTE_RECREE_APRES_MISE_A_JOUR')
             ON CONFLICT (email) DO UPDATE
             SET progression = 100,
                 is_premium = TRUE,
                 certificat_autorise = TRUE,
                 certificat_obtenu = TRUE,
                 updated_at = CURRENT_TIMESTAMP`,
            [nom, sexe, email, tel, domaine, pays, ville, niveau, defaultHash]
        );
    }

    const { rows } = await pool.query(`SELECT COUNT(*)::INTEGER AS total FROM users`);
    const current = safeNumber(rows[0]?.total, 0);
    if (current >= 207) return;

    const domaines = ["Informatique & Réseaux", "Comptabilité & Finance", "Marketing Digital", "Entrepreneuriat", "Logistique"];
    const villes = ["Lubumbashi", "Kinshasa", "Kolwezi", "Likasi", "Goma"];

    for (let i = current + 1; i <= 207; i++) {
        const email = `membre${i}@bmjservice.cd`;
        await pool.query(
            `INSERT INTO users (nom, sexe, email, telephone, domaine, pays, ville, niveau, password, progression, is_premium)
             VALUES ($1,$2,$3,$4,$5,'RDC',$6,'Intermédiaire',$7,$8,$9)
             ON CONFLICT (email) DO NOTHING`,
            [
                `Membre BMJ ${i}`,
                i % 2 === 0 ? "F" : "M",
                email,
                `+2438${String(10000000 + i).slice(-8)}`,
                domaines[i % domaines.length],
                villes[i % villes.length],
                defaultHash,
                15 + (i % 80),
                i % 3 !== 0
            ]
        );
    }
    console.log("[SEED] Membres synchronisés sur musiwa2027 (207 utilisateurs).");
}

async function ensureSurveyDatabase() {
    if (surveyDatabaseReady) return;
    if (surveyDatabasePromise) return surveyDatabasePromise;

    surveyDatabasePromise = (async () => {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS surveys (
                id SERIAL PRIMARY KEY,
                title TEXT NOT NULL,
                description TEXT NOT NULL,
                reward_cdf NUMERIC(14, 2) NOT NULL DEFAULT 0,
                duration_minutes INTEGER NOT NULL DEFAULT 0,
                questions JSONB NOT NULL DEFAULT '[]'::jsonb,
                status TEXT NOT NULL DEFAULT 'draft',
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                published_at TIMESTAMP NULL
            )
        `);
        await pool.query(`
            CREATE TABLE IF NOT EXISTS survey_participations (
                id SERIAL PRIMARY KEY,
                survey_id INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                status TEXT NOT NULL DEFAULT 'pending',
                answers JSONB NOT NULL DEFAULT '[]'::jsonb,
                reward_cdf NUMERIC(14, 2) NOT NULL DEFAULT 0,
                started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                completed_at TIMESTAMP NULL,
                UNIQUE (survey_id, user_id)
            )
        `);
        surveyDatabaseReady = true;
    })();

    try {
        await surveyDatabasePromise;
    } catch (err) {
        surveyDatabasePromise = null;
        throw err;
    }
}

/* ============================================================
   PROGRESSION AUTOMATIQUE
============================================================ */

async function ensureSpecialUsersCompleted() {
    for (const email of EMAILS_UTILISATEURS_100) {
        await pool.query(
            `UPDATE users
             SET progression = 100,
                 is_premium = TRUE,
                 certificat_autorise = TRUE,
                 certificat_obtenu = TRUE,
                 progression_last_updated_at = COALESCE(progression_last_updated_at, CURRENT_TIMESTAMP)
             WHERE LOWER(TRIM(email)) = LOWER(TRIM($1))`,
            [email]
        );
    }
}

async function initializeUserProgressions() {
    await ensureSpecialUsersCompleted();
    const { rows } = await pool.query(
        `SELECT id, email, progression, progression_last_updated_at
         FROM users WHERE COALESCE(is_premium, false) = true ORDER BY id ASC`
    );
    for (const user of rows) {
        if (isSpecial100User(user.email)) continue;
        if (normalizeProgression(user.progression, 0) <= 0) {
            await pool.query(
                `UPDATE users SET progression = $1, progression_last_updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
                [randomProgression(), user.id]
            );
        } else if (!user.progression_last_updated_at) {
            await pool.query(
                `UPDATE users SET progression_last_updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                [user.id]
            );
        }
    }
}

async function updateRandomProgressions() {
    if (progressionJobRunning) return;
    progressionJobRunning = true;
    try {
        await ensureSpecialUsersCompleted();
        const dateLimite = new Date(Date.now() - PROGRESSION_INTERVALLE);
        const { rows } = await pool.query(
            `SELECT id, email, progression, progression_last_updated_at
             FROM users
             WHERE COALESCE(is_premium, false) = true
               AND COALESCE(progression, 0) < 100
               AND progression_last_updated_at IS NOT NULL
               AND progression_last_updated_at <= $1`,
            [dateLimite]
        );
        for (const user of rows) {
            if (isSpecial100User(user.email)) continue;
            const nextProg = Math.min(100, normalizeProgression(user.progression, 10) + randomProgression());
            await pool.query(
                `UPDATE users SET progression = $1, progression_last_updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
                [nextProg, user.id]
            );
        }
    } finally {
        progressionJobRunning = false;
    }
}

/* ============================================================
   SANTÉ & ADMIN AUTH
============================================================ */

app.get("/", (req, res) => {
    res.json({
        success: true,
        name: "BMJ SERVICE BACKEND",
        url: "https://back-end-12027.onrender.com",
        database: "musiwa2027",
        database_ready: dbReady,
        version: "31.1.0",
        status: "active"
    });
});

app.get("/api/health", async (req, res) => {
    try {
        await pool.query("SELECT 1");
        dbReady = true;
        res.json({ success: true, status: "healthy", database: "connected", time: new Date().toISOString() });
    } catch (error) {
        res.status(503).json({ success: false, status: "unhealthy", error: error.message });
    }
});

app.get("/api/test-db", async (req, res) => {
    try {
        const r = await pool.query("SELECT NOW() AS server_time");
        res.json({ success: true, database: "connected", server_time: r.rows[0].server_time });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

app.post("/api/admin/login", async (req, res) => {
    const email = clean(req.body?.email).toLowerCase();
    const password = String(req.body?.password || "");
    if (email !== ADMIN_EMAIL || password !== ADMIN_PASSWORD) {
        return res.status(401).json({ success: false, message: "Identifiants administrateur incorrects." });
    }
    const token = createToken();
    adminTokens.set(tokenHash(token), { email: ADMIN_EMAIL, created_at: new Date().toISOString() });
    await logAdminAction("CONNEXION_ADMIN", "Connexion administrateur");
    res.json({ success: true, token, admin: { email: ADMIN_EMAIL } });
});

app.get("/api/admin/session", adminAuth, (req, res) => {
    res.json({ success: true, authenticated: true, admin: req.admin });
});

app.post("/api/admin/logout", adminAuth, (req, res) => {
    adminTokens.delete(tokenHash(req.adminToken));
    res.json({ success: true, message: "Déconnexion réussie." });
});

/* ============================================================
   AUTH UTILISATEUR (AVEC RECRÉATION & ACCÈS SPÉCIAUX)
============================================================ */

async function registerUser(req, res) {
    try {
        const nom = clean(req.body?.nom);
        const sexe = clean(req.body?.sexe);
        const email = clean(req.body?.email).toLowerCase();
        const indicatif = clean(req.body?.indicatif);
        let telephone = clean(req.body?.telephone);
        const domaine = clean(req.body?.domaine);
        const pays = clean(req.body?.pays) || "RDC";
        const ville = clean(req.body?.ville);
        const niveau = clean(req.body?.niveau) || "Débutant";
        const password = String(req.body?.password || "");
        const photo = clean(req.body?.photo);

        if (indicatif && telephone && !telephone.startsWith("+")) telephone = `${indicatif}${telephone}`;
        if (!nom || !isValidEmail(email) || password.length < 6) {
            return res.status(400).json({ success: false, message: "Nom, email valide et mot de passe (6+ caractères) requis." });
        }

        const special = isSpecial100User(email);
        const progression = special ? 100 : 10 + Math.floor(Math.random() * 16);

        if (requiresAccountRecreation(email)) {
            const existing = await pool.query(`SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`, [email]);
            if (existing.rows.length) {
                const updated = await pool.query(
                    `UPDATE users
                     SET nom = $1,
                         sexe = COALESCE(NULLIF($2,''), sexe),
                         telephone = COALESCE(NULLIF($3,''), telephone),
                         domaine = COALESCE(NULLIF($4,''), domaine),
                         pays = $5,
                         ville = COALESCE(NULLIF($6,''), ville),
                         niveau = $7,
                         password = $8,
                         photo = COALESCE(NULLIF($9,''), photo),
                         progression = 100,
                         is_premium = TRUE,
                         certificat_autorise = TRUE,
                         certificat_obtenu = TRUE,
                         notes_admin = 'COMPTE_RECREE_APRES_MISE_A_JOUR',
                         updated_at = CURRENT_TIMESTAMP
                     WHERE id = $10 RETURNING *`,
                    [nom, sexe, telephone, domaine, pays, ville, niveau, hashPassword(password), photo, existing.rows[0].id]
                );
                await logUserActivity(existing.rows[0].id, "RECREATION_COMPTE", "Compte recréé avec accès complet");
                return res.status(201).json({ success: true, message: "Compte recréé avec succès.", user: publicUser(updated.rows[0]) });
            }
        }

        const dup = await pool.query(`SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`, [email]);
        if (dup.rows.length) {
            return res.status(409).json({ success: false, message: "Cette adresse email est déjà utilisée." });
        }

        const created = await pool.query(
            `INSERT INTO users (nom, sexe, email, telephone, domaine, pays, ville, niveau, password, photo, progression, is_premium, certificat_autorise, certificat_obtenu, notes_admin)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$12,$13)
             RETURNING *`,
            [
                nom, sexe, email, telephone, domaine, pays, ville, niveau,
                hashPassword(password), photo, progression, special,
                special ? "COMPTE_RECREE_APRES_MISE_A_JOUR" : null
            ]
        );

        await logUserActivity(created.rows[0].id, "INSCRIPTION", `Progression initiale ${progression}%`);
        return res.status(201).json({ success: true, message: "Inscription réussie", user: publicUser(created.rows[0]) });
    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({ success: false, message: "Cette adresse email est déjà utilisée." });
        }
        return res.status(500).json({ success: false, message: "Erreur lors de l'inscription." });
    }
}

app.post("/api/inscription", registerUser);
app.post("/api/register", registerUser);

async function loginUser(req, res) {
    try {
        const email = clean(req.body?.email || req.body?.identifiant || req.body?.username).toLowerCase();
        const password = String(req.body?.password || "");
        if (!isValidEmail(email)) {
            return res.status(400).json({ success: false, message: "Adresse email invalide." });
        }

        if (requiresAccountRecreation(email)) {
            const check = await pool.query(`SELECT notes_admin FROM users WHERE LOWER(email) = $1 LIMIT 1`, [email]);
            const row = check.rows[0];
            if (!row || row.notes_admin !== "COMPTE_RECREE_APRES_MISE_A_JOUR") {
                const msg = "Veuillez créer à nouveau un compte suite aux mises à jour du système BMJ SERVICE.";
                return res.status(403).json({
                    success: false,
                    show_update_modal: true,
                    code: "ACCOUNT_RECREATION_REQUIRED",
                    title: "Mise à jour du système",
                    message: msg,
                    redirect_url: REGISTER_PAGE_URL
                });
            }
        }

        if (!password) {
            return res.status(400).json({ success: false, message: "Le mot de passe est requis." });
        }

        const found = await pool.query(`SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1`, [email]);
        if (!found.rows.length || found.rows[0].password !== hashPassword(password)) {
            return res.status(401).json({ success: false, message: "Email ou mot de passe incorrect." });
        }

        const user = found.rows[0];
        if (user.is_blocked) {
            return res.status(403).json({ success: false, message: "Ce compte a été bloqué par l'administration." });
        }

        if (isSpecial100User(user.email)) {
            user.progression = 100;
            user.is_premium = true;
            user.certificat_autorise = true;
            user.certificat_obtenu = true;
            await pool.query(
                `UPDATE users SET progression = 100, is_premium = TRUE, certificat_autorise = TRUE, certificat_obtenu = TRUE, last_login = CURRENT_TIMESTAMP WHERE id = $1`,
                [user.id]
            );
        } else {
            await pool.query(`UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = $1`, [user.id]);
        }

        await logUserActivity(user.id, "CONNEXION", "Connexion utilisateur");
        return res.json({ success: true, message: "Connexion réussie", user: publicUser(user) });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur serveur." });
    }
}

app.post("/api/connexion", loginUser);
app.post("/api/login", loginUser);

/* ============================================================
   GOLDVAULT
============================================================ */

app.post("/api/goldvault/user", async (req, res) => {
    try {
        const nom = clean(req.body?.nom);
        const telephone = clean(req.body?.telephone);
        if (!nom || !telephone) {
            return res.status(400).json({ success: false, message: "Nom et téléphone obligatoires." });
        }
        const existing = await pool.query(`SELECT id FROM users WHERE telephone = $1 LIMIT 1`, [telephone]);
        let userId;
        if (existing.rows.length) {
            userId = existing.rows[0].id;
            await pool.query(`UPDATE users SET nom = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`, [nom, userId]);
        } else {
            const created = await pool.query(`INSERT INTO users (nom, telephone) VALUES ($1, $2) RETURNING id`, [nom, telephone]);
            userId = created.rows[0].id;
        }
        await logUserActivity(userId, "GOLDVAULT_LOGIN", { nom, telephone });
        return res.json({ success: true, user_id: userId });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur interne du serveur." });
    }
});

app.post("/api/goldvault/upload", async (req, res) => {
    try {
        const { user_id, nom, telephone, video_url, file_size, duration } = req.body || {};
        if (!video_url) return res.status(400).json({ success: false, message: "Aucun flux vidéo fourni." });
        const inserted = await pool.query(
            `INSERT INTO screen_recordings (user_id, nom, telephone, video_url, file_size, duration)
             VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
            [user_id ? Number(user_id) : null, clean(nom), clean(telephone), clean(video_url), clean(file_size || "0 MB"), clean(duration || "00:00")]
        );
        return res.json({ success: true, recording_id: inserted.rows[0].id });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur sauvegarde vidéo." });
    }
});

/* ============================================================
   ADMIN : STATS, USERS, PAIEMENTS, CERTIFICATS, SMS, SONDAGES
============================================================ */

app.get("/api/admin/statistiques", adminAuth, async (req, res) => {
    try {
        const [u, p, m, c] = await Promise.all([
            pool.query(`SELECT COUNT(*)::INTEGER AS total_users,
                               COUNT(*) FILTER (WHERE COALESCE(is_premium,false)=true)::INTEGER AS premium_users,
                               COUNT(*) FILTER (WHERE COALESCE(is_blocked,false)=true)::INTEGER AS blocked_users,
                               COUNT(*) FILTER (WHERE created_at >= CURRENT_DATE)::INTEGER AS today_users FROM users`),
            pool.query(`SELECT COUNT(*)::INTEGER AS total_payments,
                               COUNT(*) FILTER (WHERE LOWER(COALESCE(statut,'')) IN ('pending','en_attente','en attente'))::INTEGER AS pending_payments,
                               COALESCE(SUM(CASE WHEN LOWER(COALESCE(statut,'')) IN ('validated','valide','validé','approved') THEN COALESCE(montant,0) ELSE 0 END),0)::NUMERIC AS revenue
                        FROM demandes_paiement`),
            pool.query(`SELECT COUNT(*)::INTEGER AS total_messages FROM messages`),
            pool.query(`SELECT COUNT(*)::INTEGER AS total_certificates FROM certificates`)
        ]);
        return res.json({
            success: true,
            users: safeNumber(u.rows[0]?.total_users),
            premium: safeNumber(u.rows[0]?.premium_users),
            blocked: safeNumber(u.rows[0]?.blocked_users),
            today: safeNumber(u.rows[0]?.today_users),
            pending: safeNumber(p.rows[0]?.pending_payments),
            revenue: safeNumber(p.rows[0]?.revenue),
            totalPayments: safeNumber(p.rows[0]?.total_payments),
            messages: safeNumber(m.rows[0]?.total_messages),
            certificates: safeNumber(c.rows[0]?.total_certificates)
        });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur statistiques." });
    }
});

app.get("/api/admin/users", adminAuth, async (req, res) => {
    const search = clean(req.query.search);
    const rows = search
        ? await pool.query(`SELECT * FROM users WHERE nom ILIKE $1 OR email ILIKE $1 OR telephone ILIKE $1 ORDER BY id DESC`, [`%${search}%`])
        : await pool.query(`SELECT * FROM users ORDER BY id DESC`);
    res.json({ success: true, count: rows.rows.length, users: rows.rows.map(publicUser) });
});

app.get("/api/admin/users/:id", adminAuth, async (req, res) => {
    const id = Number(req.params.id);
    const u = await pool.query(`SELECT * FROM users WHERE id = $1`, [id]);
    if (!u.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable." });
    const [payments, messages, certificates, notifications] = await Promise.all([
        pool.query(`SELECT * FROM demandes_paiement WHERE user_id = $1 ORDER BY id DESC`, [id]),
        pool.query(`SELECT * FROM messages WHERE recipient_user_id = $1 ORDER BY id ASC`, [id]),
        pool.query(`SELECT * FROM certificates WHERE user_id = $1 ORDER BY id DESC`, [id]),
        pool.query(`SELECT * FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 200`, [id])
    ]);
    res.json({ success: true, user: publicUser(u.rows[0]), payments: payments.rows, messages: messages.rows, certificates: certificates.rows, notifications: notifications.rows });
});

app.patch("/api/admin/users/:id/block", adminAuth, async (req, res) => {
    const r = await pool.query(`UPDATE users SET is_blocked=TRUE, updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING id, is_blocked`, [Number(req.params.id)]);
    if (!r.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable." });
    res.json({ success: true, user: r.rows[0] });
});

app.patch("/api/admin/users/:id/unblock", adminAuth, async (req, res) => {
    const r = await pool.query(`UPDATE users SET is_blocked=FALSE, updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING id, is_blocked`, [Number(req.params.id)]);
    if (!r.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable." });
    res.json({ success: true, user: r.rows[0] });
});

app.patch("/api/admin/users/:id/premium", adminAuth, async (req, res) => {
    const id = Number(req.params.id);
    const r = await pool.query(`UPDATE users SET is_premium=TRUE, updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING id, is_premium`, [id]);
    if (!r.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable." });
    await createNotification(pool, id, "Compte Premium activé", "Votre compte BMJ SERVICE est maintenant Premium.", "premium");
    res.json({ success: true, user: r.rows[0] });
});

app.patch("/api/admin/users/:id/certificat", adminAuth, async (req, res) => {
    const allowed = booleanValue(req.body?.certificat_autorise ?? req.body?.allowed);
    const r = await pool.query(`UPDATE users SET certificat_autorise=$1, updated_at=CURRENT_TIMESTAMP WHERE id=$2 RETURNING id, certificat_autorise`, [allowed, Number(req.params.id)]);
    if (!r.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable." });
    res.json({ success: true, user: r.rows[0] });
});

app.delete("/api/admin/users/:id", adminAuth, (req, res) => {
    res.status(405).json({ success: false, code: "USER_DELETION_DISABLED", message: "Suppression désactivée." });
});

app.post("/api/admin/messages/user", adminAuth, async (req, res) => {
    const userId = getMessageUserId(req.body);
    const data = normalizeAdminMessageData(req.body);
    if (!userId || !data.message) return res.status(400).json({ success: false, message: "user_id et message requis." });
    const r = await pool.query(
        `INSERT INTO messages (sender_type, recipient_type, recipient_user_id, audience, subject, message, priority)
         VALUES ('admin','user',$1,'user',$2,$3,$4) RETURNING *`,
        [userId, data.subject, data.message, data.priority]
    );
    await createNotification(pool, userId, data.subject, data.message, "message");
    res.status(201).json({ success: true, message: r.rows[0] });
});

app.post("/api/admin/messages/all", adminAuth, async (req, res) => {
    const data = normalizeAdminMessageData(req.body);
    if (!data.message) return res.status(400).json({ success: false, message: "Message vide." });
    const users = await pool.query(`SELECT id FROM users`);
    for (const u of users.rows) {
        await pool.query(
            `INSERT INTO messages (sender_type, recipient_type, recipient_user_id, audience, subject, message, priority)
             VALUES ('admin','user',$1,'all',$2,$3,$4)`,
            [u.id, data.subject, data.message, data.priority]
        );
    }
    res.status(201).json({ success: true, count: users.rows.length });
});

app.post("/api/admin/sms/send", adminAuth, async (req, res) => {
    const userId = getSmsUserIdFromRequest(req);
    const data = normalizeSmsData(req.body);
    if (!userId || !data.message) return res.status(400).json({ success: false, message: "user_id et message requis." });
    const r = await pool.query(
        `INSERT INTO sms_messages (sender_type, recipient_user_id, subject, message, priority, audience)
         VALUES ('admin',$1,$2,$3,$4,'user') RETURNING *`,
        [userId, data.subject, data.message, data.priority]
    );
    await createNotification(pool, userId, data.subject, data.message, "message");
    res.status(201).json({ success: true, sms: r.rows[0] });
});

app.get("/api/user/sms", userSmsAuth, async (req, res) => {
    const r = await pool.query(
        `SELECT * FROM sms_messages WHERE recipient_user_id = $1 AND COALESCE(is_archived,false)=false ORDER BY id ASC`,
        [req.smsUserId]
    );
    res.json({ success: true, user: req.smsUser, messages: r.rows });
});

app.get("/api/admin/demandes-paiement", adminAuth, async (req, res) => {
    const r = await pool.query(`SELECT * FROM demandes_paiement ORDER BY id DESC`);
    res.json({ success: true, demandes: r.rows });
});

app.patch("/api/demandes-paiement/:id/valider", adminAuth, async (req, res) => {
    const p = await pool.query(`UPDATE demandes_paiement SET statut='valide', updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING user_id`, [Number(req.params.id)]);
    if (!p.rows.length) return res.status(404).json({ success: false, message: "Demande introuvable." });
    await pool.query(`UPDATE users SET is_premium=TRUE, updated_at=CURRENT_TIMESTAMP WHERE id=$1`, [p.rows[0].user_id]);
    await createNotification(pool, p.rows[0].user_id, "Paiement validé", "Votre compte Premium est actif.", "premium");
    res.json({ success: true, message: "Paiement validé." });
});

app.get("/api/surveys", async (req, res) => {
    await ensureSurveyDatabase();
    const r = await pool.query(`SELECT * FROM surveys WHERE status = 'published' ORDER BY published_at DESC NULLS LAST`);
    res.json({ success: true, surveys: r.rows });
});

app.post("/api/admin/surveys", adminAuth, async (req, res) => {
    await ensureSurveyDatabase();
    const title = clean(req.body?.title);
    const description = clean(req.body?.description);
    if (!title || !description) return res.status(400).json({ success: false, message: "Titre et description requis." });
    const r = await pool.query(
        `INSERT INTO surveys (title, description, reward_cdf, duration_minutes, questions, status)
         VALUES ($1,$2,$3,$4,$5,'draft') RETURNING *`,
        [title, description, safeNumber(req.body?.reward_cdf), safeNumber(req.body?.duration_minutes), JSON.stringify(req.body?.questions || [])]
    );
    res.status(201).json({ success: true, survey: r.rows[0] });
});

/* ============================================================
   UTILISATEUR : PROFIL, MESSAGES, CERTIFICATS, PAIEMENTS
============================================================ */

app.get("/api/users/:id", async (req, res) => {
    const r = await pool.query(`SELECT * FROM users WHERE id = $1`, [Number(req.params.id)]);
    if (!r.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable." });
    res.json({ success: true, user: publicUser(r.rows[0]) });
});

app.get("/api/users/:id/messages", async (req, res) => {
    const r = await pool.query(`SELECT * FROM messages WHERE recipient_user_id = $1 ORDER BY id DESC`, [Number(req.params.id)]);
    res.json({ success: true, messages: r.rows });
});

app.patch("/api/users/:userId/messages/:messageId/read", async (req, res) => {
    const r = await pool.query(
        `UPDATE messages SET is_read = TRUE, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND recipient_user_id = $2 RETURNING id`,
        [Number(req.params.messageId), Number(req.params.userId)]
    );
    if (!r.rows.length) return res.status(404).json({ success: false, message: "Message introuvable." });
    res.json({ success: true, message: "Message marqué comme lu." });
});

app.post("/api/demandes-paiement", async (req, res) => {
    const userId = Number(req.body?.user_id);
    const montant = Number(req.body?.montant);
    const methode = clean(req.body?.methode);
    if (!Number.isInteger(userId) || userId <= 0 || !Number.isFinite(montant) || montant <= 0 || !methode) {
        return res.status(400).json({ success: false, message: "Informations de paiement incomplètes." });
    }
    const r = await pool.query(
        `INSERT INTO demandes_paiement (user_id, telephone_paiement, montant, methode, reference_paiement, preuve_paiement, statut)
         VALUES ($1,$2,$3,$4,$5,$6,'pending') RETURNING *`,
        [userId, clean(req.body?.telephone_paiement), montant, methode, clean(req.body?.reference_paiement), clean(req.body?.preuve_paiement)]
    );
    res.status(201).json({ success: true, demande: r.rows[0] });
});

app.use("/api", (req, res) => {
    res.status(404).json({ success: false, message: "Route API introuvable", method: req.method, path: req.originalUrl });
});

app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    console.error("Erreur globale:", error);
    res.status(500).json({ success: false, message: "Erreur interne du serveur", error: error.message });
});

setTimeout(async () => {
    try {
        await initializeUserProgressions();
    } catch (e) {
        console.error("[PROGRESSION INIT]", e.message);
    }
}, 5000);

setInterval(() => {
    updateRandomProgressions().catch((e) => console.error("[PROGRESSION JOB]", e.message));
}, PROGRESSION_INTERVALLE);

async function startServer() {
    await initDatabase();
    await seedUsersIfNeeded();
    app.listen(PORT, "0.0.0.0", () => {
        console.log(`[BMJ SERVICE] Backend démarré sur le port ${PORT} -> musiwa2027 (207 membres + accès spéciaux)`);
    });
}

startServer().catch((err) => {
    console.error("Impossible de démarrer le serveur:", err);
    process.exit(1);
});
