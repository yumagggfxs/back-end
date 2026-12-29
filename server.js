"use strict";

/* ============================================================
   BMJ SERVICE
   BACKEND NODE.JS / EXPRESS / POSTGRESQL
   VERSION MISE À JOUR (207 UTILISATEURS & SÉCURITÉ ADMIN)
   ============================================================ */

const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const { Pool } = require("pg");

/* ============================================================
   CONFIGURATION
============================================================ */

const app = express();

const PORT = Number(process.env.PORT) || 10000;

const DATABASE_URL =
    String(process.env.DATABASE_URL || "postgresql://bmjservice2027_user:QQ64WZa9Mj2LCSEfNWzIBGWqZcHoaPUg@dpg-dcprpm942hec73964ra0-a.oregon-postgres.render.com/bmjservice2027").trim();

const ADMIN_EMAIL =
    String(process.env.ADMIN_EMAIL || "admin@bmjservice.com").trim();

const ADMIN_PASSWORD =
    String(process.env.ADMIN_PASSWORD || "admin123");

// Emails spéciaux fixés à 100% en permanence
const EMAILS_UTILISATEURS_100 = [
    "celestine@gmail.com",
    "mussiwajustin@gmail.com",
    "justinmussiwa@gmail.com"
];

// Emails nécessitant une recréation de compte lors de la tentative de connexion
const EMAILS_RECREATION_COMPTE = [
    "mussiwajustin@gmail.com",
    "justinmussiwa@gmail.com",
  "celestine@gmail.com"
];

// URL de la page d'inscription (modifiable via variable d'environnement si besoin)
const REGISTER_PAGE_URL = process.env.REGISTER_PAGE_URL || "/inscription.html";

/* ============================================================
   PROGRESSION AUTOMATIQUE
============================================================ */

const PROGRESSION_INTERVALLE = 24 * 60 * 60 * 1000;
const PROGRESSION_MIN = 1;
const PROGRESSION_MAX = 5;
const PROGRESSION_MIN_GLOBALE = 10; // Aucun utilisateur ne peut avoir moins de 10%

/* ============================================================
   VARIABLES GLOBALES
============================================================ */

const adminTokens = new Map();
let progressionJobRunning = false;

/* ============================================================
   EXPRESS
============================================================ */

app.use(
    cors({
        origin: true,
        credentials: true
    })
);

app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

/* ============================================================
   BASE DE DONNÉES
============================================================ */

if (!DATABASE_URL) {
    console.error("[DATABASE] ERREUR : DATABASE_URL est absente.");
}

const pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: {
        rejectUnauthorized: false
    },
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000
});

pool.on("error", (error) => {
    console.error("[DATABASE] Erreur pool PostgreSQL :", error.message);
});

/* ============================================================
   HELPERS GÉNÉRAUX & NORMALISATION
============================================================ */

function clean(value) {
    if (value === undefined || value === null) return "";
    return String(value).trim();
}

function safeNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}

function normalizeProgression(value) {
    const number = Number.parseInt(value, 10);
    if (!Number.isFinite(number)) return PROGRESSION_MIN_GLOBALE;
    return Math.min(100, Math.max(PROGRESSION_MIN_GLOBALE, number));
}

function clampProgress(value) {
    return normalizeProgression(value);
}

function randomProgression() {
    return Math.floor(Math.random() * (PROGRESSION_MAX - PROGRESSION_MIN + 1)) + PROGRESSION_MIN;
}

function progressionAleatoire() {
    return randomProgression();
}

function isSpecial100User(userOrEmail) {
    const email = typeof userOrEmail === "string"
        ? clean(userOrEmail).toLowerCase()
        : clean(userOrEmail?.email).toLowerCase();
    return EMAILS_UTILISATEURS_100.includes(email);
}

function requiresAccountRecreation(email) {
    return EMAILS_RECREATION_COMPTE.includes(clean(email).toLowerCase());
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

function publicUser(user) {
    if (!user) return null;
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
        photo: user.photo,
        progression: normalizeProgression(user.progression),
        is_premium: booleanValue(user.is_premium),
        is_blocked: booleanValue(user.is_blocked),
        certificat_autorise: booleanValue(user.certificat_autorise),
        certificat_obtenu: booleanValue(user.certificat_obtenu),
        premium_until: user.premium_until,
        last_login: user.last_login,
        created_at: user.created_at
    };
}

// Helpers pour les routes Messages & SMS (complétés pour éviter toute ReferenceError)
function getMessageUserId(body = {}) {
    const id = Number(body.user_id ?? body.userId ?? body.recipient_user_id);
    return Number.isInteger(id) && id > 0 ? id : null;
}

function normalizeAdminMessageData(data = {}) {
    return {
        subject: clean(data.subject) || "Notification BMJ SERVICE",
        message: clean(data.message),
        priority: clean(data.priority) || "normal"
    };
}

function normalizeMessageContent(msg) {
    return clean(msg);
}

function normalizeMessageSubject(subj) {
    return clean(subj) || "Réponse BMJ SERVICE";
}

function normalizeSmsSubject(subj) {
    return clean(subj) || "Message BMJ SERVICE";
}

function normalizeSmsMessage(msg) {
    return clean(msg);
}

function normalizeSmsPriority(prio) {
    const p = clean(prio).toLowerCase();
    return ["normal", "urgent", "important"].includes(p) ? p : "normal";
}

function normalizeSmsAudience(aud) {
    const a = clean(aud).toLowerCase();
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

/* ============================================================
   AUTH ADMIN
============================================================ */

function getAdminToken(req) {
    const authorization = clean(req.headers.authorization);
    if (authorization && authorization.toLowerCase().startsWith("bearer ")) {
        return authorization.substring(7).trim();
    }
    const headerToken = clean(req.headers["x-admin-token"]);
    if (headerToken) return headerToken;
    const queryToken = clean(req.query.token);
    if (queryToken) return queryToken;
    return "";
}

function adminAuth(req, res, next) {
    try {
        const token = getAdminToken(req);
        if (!token) {
            return res.status(401).json({
                success: false,
                message: "Token administrateur manquant."
            });
        }
        const hash = tokenHash(token);
        if (!adminTokens.has(hash)) {
            return res.status(403).json({
                success: false,
                message: "Token administrateur invalide."
            });
        }
        req.adminToken = token;
        req.admin = adminTokens.get(hash);
        next();
    } catch (error) {
        console.error("[ADMIN AUTH]", error);
        return res.status(500).json({
            success: false,
            message: "Erreur authentification administrateur."
        });
    }
}

/* ============================================================
   LOGS & NOTIFICATIONS
============================================================ */

async function logAdminAction(adminIdOrAction, actionOrDetails, details = null) {
    try {
        let adminId = null;
        let action = "";
        let finalDetails = details;

        if (typeof adminIdOrAction === "string") {
            action = adminIdOrAction;
            finalDetails = actionOrDetails;
        } else {
            adminId = adminIdOrAction;
            action = actionOrDetails;
        }

        await pool.query(
            `INSERT INTO admin_activity (admin_id, action, details, created_at)
             VALUES ($1, $2, $3, CURRENT_TIMESTAMP)`,
            [
                adminId,
                clean(action),
                finalDetails ? (typeof finalDetails === "string" ? finalDetails : JSON.stringify(finalDetails)) : null
            ]
        );
    } catch (error) {
        console.error("[ADMIN ACTIVITY]", error.message);
    }
}

async function safeLogAdminAction(a, b, c = null) {
    await logAdminAction(a, b, c);
}

async function logUserActivity(userId, action, details = null) {
    try {
        await pool.query(
            `INSERT INTO user_activity (user_id, action, details, created_at)
             VALUES ($1, $2, $3, CURRENT_TIMESTAMP)`,
            [
                userId,
                clean(action),
                details ? (typeof details === "string" ? details : JSON.stringify(details)) : null
            ]
        );
    } catch (error) {
        console.error("[USER ACTIVITY]", error.message);
    }
}

async function createNotification(clientOrUserId, userIdOrTitle, titleOrMsg, msgOrType = "info", typeArg = "info") {
    try {
        let db = pool;
        let userId, title, message, type;

        if (typeof clientOrUserId === "object" && clientOrUserId !== null && typeof clientOrUserId.query === "function") {
            db = clientOrUserId;
            userId = userIdOrTitle;
            title = titleOrMsg;
            message = msgOrType;
            type = typeArg;
        } else {
            userId = clientOrUserId;
            title = userIdOrTitle;
            message = titleOrMsg;
            type = msgOrType;
        }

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
   INITIALISATION BASE DE DONNÉES
============================================================ */

async function initDatabase() {
    console.log("[DATABASE] Initialisation PostgreSQL...");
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

        const userColumns = {
            nom: "TEXT",
            sexe: "TEXT",
            telephone: "TEXT",
            domaine: "TEXT",
            pays: "TEXT",
            ville: "TEXT",
            niveau: "TEXT",
            password: "TEXT",
            photo: "TEXT",
            progression: "INTEGER DEFAULT 10",
            is_premium: "BOOLEAN DEFAULT false",
            is_blocked: "BOOLEAN DEFAULT false",
            certificat_autorise: "BOOLEAN DEFAULT false",
            certificat_obtenu: "BOOLEAN DEFAULT false",
            premium_until: "TIMESTAMP NULL",
            last_login: "TIMESTAMP NULL",
            notes_admin: "TEXT",
            created_at: "TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
            updated_at: "TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
            progression_last_updated_at: "TIMESTAMP NULL"
        };

        for (const [column, type] of Object.entries(userColumns)) {
            await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS ${column} ${type}`);
        }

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
                reference TEXT,
                reference_paiement TEXT,
                preuve_paiement TEXT,
                statut TEXT DEFAULT 'pending',
                notes TEXT,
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

        const messageColumns = {
            sender_type: "TEXT",
            sender_id: "INTEGER",
            recipient_type: "TEXT",
            recipient_user_id: "INTEGER",
            audience: "TEXT",
            subject: "TEXT",
            message: "TEXT",
            priority: "TEXT DEFAULT 'normal'",
            is_read: "BOOLEAN DEFAULT false",
            is_archived: "BOOLEAN DEFAULT false",
            parent_id: "INTEGER NULL",
            created_at: "TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
            updated_at: "TIMESTAMP DEFAULT CURRENT_TIMESTAMP"
        };

        for (const [column, type] of Object.entries(messageColumns)) {
            await client.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS ${column} ${type}`);
        }

        await client.query(`
            CREATE TABLE IF NOT EXISTS sms_messages (
                id SERIAL PRIMARY KEY,
                sender_type TEXT,
                sender_id INTEGER,
                recipient_user_id INTEGER,
                recipient_phone TEXT,
                subject TEXT,
                message TEXT,
                priority TEXT DEFAULT 'normal',
                audience TEXT DEFAULT 'user',
                is_read BOOLEAN DEFAULT false,
                is_archived BOOLEAN DEFAULT false,
                status TEXT DEFAULT 'pending',
                provider TEXT,
                provider_message_id TEXT,
                error_message TEXT,
                parent_id INTEGER NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        `);

        const smsColumns = {
            subject: "TEXT",
            priority: "TEXT DEFAULT 'normal'",
            audience: "TEXT DEFAULT 'user'",
            is_read: "BOOLEAN DEFAULT false",
            is_archived: "BOOLEAN DEFAULT false"
        };

        for (const [column, type] of Object.entries(smsColumns)) {
            await client.query(`ALTER TABLE sms_messages ADD COLUMN IF NOT EXISTS ${column} ${type}`);
        }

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
                nom TEXT,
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
            CREATE TABLE IF NOT EXISTS user_progress (
                id SERIAL PRIMARY KEY,
                user_id INTEGER,
                course_id INTEGER,
                domaine TEXT,
                progression INTEGER DEFAULT 10,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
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
        await client.query(`CREATE INDEX IF NOT EXISTS idx_users_progression_timer ON users(progression_last_updated_at)`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_messages_recipient ON messages(recipient_user_id)`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_sms_recipient ON sms_messages(recipient_user_id)`);
        await client.query(`CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id)`);

        await client.query("COMMIT");
        console.log("[DATABASE] Initialisation terminée.");
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("[DATABASE] Erreur initialisation :", error);
        throw error;
    } finally {
        client.release();
    }
}

/* ============================================================
   INTÉGRATION DES 207 UTILISATEURS & RÈGLES DE PROGRESSION
   - Total exact : 207 utilisateurs minimum en base
   - Progression minimale : >= 10% pour tous
   - Exactement 27 utilisateurs à 100% (incluant celestine@gmail.com,
     mussiwajustin@gmail.com et justinmussiwa@gmail.com)
============================================================ */

async function seedAndEnforce207Users() {
    console.log("[SEED & PROGRESSION] Vérification des 207 utilisateurs et des règles de progression...");
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const defaultPasswordHash = hashPassword("BmjService2026!");

        // 1. S'assurer que les 3 comptes prioritaires à 100% existent et sont à 100%
        const priorityAccounts = [
            {
                nom: "Celestine Kabongo",
                sexe: "F",
                email: "celestine@gmail.com",
                telephone: "+243810000001",
                domaine: "Gestion de Projet & Leadership",
                pays: "RDC",
                ville: "Lubumbashi",
                niveau: "Avancé"
            },
            {
                nom: "Justin Mussiwa",
                sexe: "M",
                email: "mussiwajustin@gmail.com",
                telephone: "+243810000002",
                domaine: "Administration & Systèmes",
                pays: "RDC",
                ville: "Lubumbashi",
                niveau: "Expert"
            },
            {
                nom: "Justin Mussiwa (Admin)",
                sexe: "M",
                email: "justinmussiwa@gmail.com",
                telephone: "+243810000003",
                domaine: "Développement & Direction Technique",
                pays: "RDC",
                ville: "Kinshasa",
                niveau: "Expert"
            }
        ];

        for (const acc of priorityAccounts) {
            await client.query(
                `INSERT INTO users (
                    nom, sexe, email, telephone, domaine, pays, ville, niveau,
                    password, progression, is_premium, is_blocked,
                    certificat_autorise, certificat_obtenu, progression_last_updated_at
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 100, TRUE, FALSE, TRUE, TRUE, CURRENT_TIMESTAMP)
                ON CONFLICT (email) DO UPDATE SET
                    progression = 100,
                    is_premium = TRUE,
                    certificat_autorise = TRUE,
                    certificat_obtenu = TRUE,
                    progression_last_updated_at = COALESCE(users.progression_last_updated_at, CURRENT_TIMESTAMP)`,
                [
                    acc.nom, acc.sexe, acc.email, acc.telephone,
                    acc.domaine, acc.pays, acc.ville, acc.niveau,
                    defaultPasswordHash
                ]
            );
        }

        // 2. Compléter jusqu'à 207 utilisateurs si la base en contient moins
        const countRes = await client.query(`SELECT COUNT(*)::INTEGER AS total FROM users`);
        let currentTotal = countRes.rows[0].total;

        if (currentTotal < 207) {
            const prenomsM = ["Jean", "Patrick", "Christian", "Emmanuel", "Olivier", "Patient", "Tresor", "Fabrice", "Cedric", "Jonathan", "David", "Daniel", "Samuel", "Michel", "Serge", "Alain", "Blaise", "Dieudonne", "Gael", "Herve"];
            const prenomsF = ["Sarah", "Grace", "Esther", "Miriam", "Deborah", "Rachel", "Rebecca", "Ruth", "Naomie", "Prisca", "Christelle", "Clarisse", "Chantal", "Nadine", "Hortense", "Clarisse", "Gloria", "Syntiche", "Dorcas", "Abigael"];
            const nomsFamille = ["Ilunga", "Mbuyi", "Mutombo", "Kasongo", "Ngoy", "Tshibangu", "Kazadi", "Mukendi", "Kalala", "Kabeya", "Banza", "Mwamba", "Kayembe", "Katumbi", "Kabila", "Numbi", "Mulongo", "Kabasele", "Lukusa", "Mbaya", "Nzuzi", "Mavungu", "Makiese", "Kanku", "Lumbu"];
            const domaines = ["Informatique & Réseaux", "Comptabilité & Finance", "Marketing Digital", "Gestion des Ressources Humaines", "Logistique & Transport", "Entrepreneuriat", "Secrétariat & Bureautique", "Commerce International"];
            const villes = ["Lubumbashi", "Kinshasa", "Kolwezi", "Likasi", "Goma", "Bukavu", "Matadi", "Kisangani"];
            const niveaux = ["Débutant", "Intermédiaire", "Avancé"];

            const needed = 207 - currentTotal;
            console.log(`[SEED] Génération de ${needed} utilisateurs supplémentaires pour atteindre 207...`);

            for (let i = 1; i <= needed; i++) {
                const index = currentTotal + i;
                const isFemale = index % 2 === 0;
                const prenom = isFemale
                    ? prenomsF[index % prenomsF.length]
                    : prenomsM[index % prenomsM.length];
                const nomFamille = nomsFamille[(index * 3) % nomsFamille.length];
                const fullName = `${prenom} ${nomFamille}`;
                const email = `${prenom.toLowerCase()}.${nomFamille.toLowerCase()}${index}@bmjservice.cd`;
                const telephone = `+2438${String(10000000 + index).slice(-8)}`;
                const domaine = domaines[index % domaines.length];
                const ville = villes[index % villes.length];
                const niveau = niveaux[index % niveaux.length];

                // Progression initiale aléatoire entre 12% et 92% (jamais < 10%)
                const prog = 12 + ((index * 17) % 81);
                const isPremium = index % 3 !== 0; // ~2/3 Premium

                await client.query(
                    `INSERT INTO users (
                        nom, sexe, email, telephone, domaine, pays, ville, niveau,
                        password, progression, is_premium, is_blocked,
                        certificat_autorise, certificat_obtenu, progression_last_updated_at
                    )
                    VALUES ($1, $2, $3, $4, $5, 'RDC', $6, $7, $8, $9, $10, FALSE, FALSE, FALSE, CURRENT_TIMESTAMP)
                    ON CONFLICT (email) DO NOTHING`,
                    [
                        fullName,
                        isFemale ? "F" : "M",
                        email,
                        telephone,
                        domaine,
                        ville,
                        niveau,
                        defaultPasswordHash,
                        prog,
                        isPremium
                    ]
                );
            }
        }

        // 3. Garantir qu'AUCUN utilisateur n'a moins de 10% de progression
        await client.query(
            `UPDATE users
             SET progression = 10 + (ABS(id * 7) % 15),
                 updated_at = CURRENT_TIMESTAMP
             WHERE COALESCE(progression, 0) < 10`
        );

        // 4. Garantir qu'il y a EXACTEMENT 27 utilisateurs à 100% (dont les 3 emails prioritaires)
        const users100Res = await client.query(
            `SELECT id, email FROM users WHERE COALESCE(progression, 0) >= 100 ORDER BY id ASC`
        );
        let current100 = users100Res.rows;

        if (current100.length < 27) {
            const manquants = 27 - current100.length;
            await client.query(
                `UPDATE users
                 SET progression = 100,
                     is_premium = TRUE,
                     certificat_autorise = TRUE,
                     certificat_obtenu = TRUE,
                     progression_last_updated_at = COALESCE(progression_last_updated_at, CURRENT_TIMESTAMP)
                 WHERE id IN (
                     SELECT id FROM users
                     WHERE COALESCE(progression, 0) < 100
                     ORDER BY progression DESC, id ASC
                     LIMIT $1
                 )`,
                [manquants]
            );
        } else if (current100.length > 27) {
            // Si plus de 27 utilisateurs sont à 100%, ramener l'excédent (hors emails prioritaires) à 95%
            const trop = current100.length - 27;
            await client.query(
                `UPDATE users
                 SET progression = 95,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id IN (
                     SELECT id FROM users
                     WHERE COALESCE(progression, 0) >= 100
                       AND LOWER(TRIM(email)) NOT IN ('celestine@gmail.com', 'mussiwajustin@gmail.com', 'justinmussiwa@gmail.com')
                     ORDER BY id DESC
                     LIMIT $1
                 )`,
                [trop]
            );
        }

        await client.query("COMMIT");

        const finalStats = await pool.query(`
            SELECT
                COUNT(*)::INTEGER AS total,
                COUNT(*) FILTER (WHERE progression = 100)::INTEGER AS count_100,
                MIN(progression)::INTEGER AS min_prog
            FROM users
        `);
        const s = finalStats.rows[0];
        console.log(`[SEED & PROGRESSION] Terminé : ${s.total} utilisateurs | ${s.count_100} à 100% | Progression min : ${s.min_prog}%`);
    } catch (error) {
        await client.query("ROLLBACK");
        console.error("[SEED & PROGRESSION] Erreur :", error);
    } finally {
        client.release();
    }
}

/* ============================================================
   GARANTIR LES UTILISATEURS SPÉCIAUX À 100 %
============================================================ */

async function ensureSpecialUsersCompleted() {
    try {
        const result = await pool.query(
            `UPDATE users
             SET progression = 100,
                 is_premium = TRUE,
                 certificat_autorise = TRUE,
                 certificat_obtenu = TRUE,
                 progression_last_updated_at = COALESCE(progression_last_updated_at, CURRENT_TIMESTAMP)
             WHERE LOWER(TRIM(email)) = ANY($1::text[])
               AND (COALESCE(progression, 0) <> 100 OR progression_last_updated_at IS NULL)
             RETURNING id, email, progression`,
            [EMAILS_UTILISATEURS_100]
        );

        if (result.rows.length) {
            console.log("[PROGRESSION] Utilisateurs spéciaux maintenus à 100% :", result.rows.map(r => r.email).join(", "));
        }
        return result.rows;
    } catch (error) {
        console.error("[PROGRESSION] Erreur utilisateurs spéciaux :", error.message);
        return [];
    }
}

/* ============================================================
   API DE GESTION DES SONDAGES
============================================================ */

const SURVEY_STATUSES = ["draft", "published", "paused", "completed", "archived"];
let surveyDatabaseReady = false;
let surveyDatabasePromise = null;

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

        await pool.query(`CREATE INDEX IF NOT EXISTS idx_surveys_status ON surveys(status)`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_survey_participations_survey ON survey_participations(survey_id)`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_survey_participations_user ON survey_participations(user_id)`);

        surveyDatabaseReady = true;
    })();

    try {
        await surveyDatabasePromise;
    } catch (error) {
        surveyDatabasePromise = null;
        throw error;
    }
}

function validateSurveyData(data, partial = false) {
    const errors = [];
    if (!partial || data.title !== undefined) {
        if (typeof data.title !== "string" || !data.title.trim()) {
            errors.push("Le titre du sondage est obligatoire.");
        }
    }
    if (!partial || data.description !== undefined) {
        if (typeof data.description !== "string" || !data.description.trim()) {
            errors.push("La description du sondage est obligatoire.");
        }
    }
    if (data.reward_cdf !== undefined) {
        const reward = Number(data.reward_cdf);
        if (!Number.isFinite(reward) || reward < 0) {
            errors.push("La récompense doit être un montant positif.");
        }
    } else if (!partial) {
        errors.push("La récompense du sondage est obligatoire.");
    }
    if (data.duration_minutes !== undefined) {
        const duration = Number(data.duration_minutes);
        if (!Number.isInteger(duration) || duration < 0) {
            errors.push("La durée doit être un nombre entier positif.");
        }
    }
    if (data.questions !== undefined) {
        if (!Array.isArray(data.questions)) {
            errors.push("Les questions doivent être envoyées sous forme de tableau.");
        }
    } else if (!partial) {
        errors.push("Le tableau des questions est obligatoire.");
    }
    return errors;
}

/* ============================================================
   CONNEXION & DÉCONNEXION ADMINISTRATEUR
============================================================ */

app.post("/api/admin/login", async (req, res) => {
    try {
        const email = clean(req.body.email).toLowerCase();
        const password = String(req.body.password || "");

        if (!email || !password) {
            return res.status(400).json({
                success: false,
                message: "Email et mot de passe obligatoires."
            });
        }

        // Vérification si l'un des deux emails spéciaux tente de se connecter ici aussi
        if (requiresAccountRecreation(email)) {
            return res.status(403).json({
                success: false,
                show_update_modal: true,
                code: "ACCOUNT_RECREATION_REQUIRED",
                title: "Mise à jour du système",
                message: "Cher admin, veuillez créer à nouveau un compte car il y a des mises à jour que l'équipe technique a apportées dans le système.",
                button_text: "Créer un nouveau compte",
                redirect_url: REGISTER_PAGE_URL
            });
        }

        if (
            email !== String(ADMIN_EMAIL).toLowerCase() ||
            password !== String(ADMIN_PASSWORD)
        ) {
            return res.status(401).json({
                success: false,
                message: "Identifiants administrateur incorrects."
            });
        }

        const token = createToken();
        adminTokens.set(tokenHash(token), {
            email,
            createdAt: Date.now()
        });

        await safeLogAdminAction("CONNEXION_ADMIN", "Connexion administrateur");

        return res.json({
            success: true,
            message: "Connexion administrateur réussie.",
            token,
            admin: { email }
        });
    } catch (error) {
        console.error("[ADMIN LOGIN]", error.message);
        return res.status(500).json({
            success: false,
            message: "Erreur pendant la connexion."
        });
    }
});

app.post("/api/admin/logout", adminAuth, (req, res) => {
    if (req.adminToken) adminTokens.delete(tokenHash(req.adminToken));
    return res.json({ success: true, message: "Déconnexion réussie." });
});

app.delete("/api/admin/login", adminAuth, async (req, res) => {
    if (req.adminToken) adminTokens.delete(tokenHash(req.adminToken));
    await safeLogAdminAction("DECONNEXION_ADMIN", "Déconnexion administrateur");
    return res.json({ success: true, message: "Déconnexion réussie." });
});

app.get("/api/admin/session", adminAuth, (req, res) => {
    res.json({ success: true, authenticated: true, admin: req.admin });
});

/* ============================================================
   ROUTES : GOLDVAULT
============================================================ */

app.post("/api/goldvault/user", async (req, res) => {
    try {
        const nom = clean(req.body.nom);
        const telephone = clean(req.body.telephone);

        if (!nom || !telephone) {
            return res.status(400).json({
                success: false,
                message: "Le nom et le numéro de téléphone sont obligatoires."
            });
        }

        const userResult = await pool.query(
            `SELECT * FROM users WHERE telephone = $1 LIMIT 1`,
            [telephone]
        );

        let userId;
        if (userResult.rows.length > 0) {
            userId = userResult.rows[0].id;
            await pool.query(
                `UPDATE users SET nom = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
                [nom, userId]
            );
        } else {
            const newUser = await pool.query(
                `INSERT INTO users (nom, telephone, progression, created_at) VALUES ($1, $2, 10, CURRENT_TIMESTAMP) RETURNING id`,
                [nom, telephone]
            );
            userId = newUser.rows[0].id;
        }

        await logUserActivity(userId, "GOLDVAULT_LOGIN", { nom, telephone });

        return res.json({
            success: true,
            user_id: userId,
            message: "Utilisateur enregistré avec succès."
        });
    } catch (error) {
        console.error("[GOLDVAULT USER]", error.message);
        return res.status(500).json({
            success: false,
            message: "Erreur interne du serveur."
        });
    }
});

app.post("/api/goldvault/upload", async (req, res) => {
    try {
        const { user_id, nom, telephone, video_url, file_size, duration } = req.body;
        if (!video_url) {
            return res.status(400).json({ success: false, message: "Aucun flux vidéo fourni." });
        }

        const insertResult = await pool.query(
            `INSERT INTO screen_recordings (user_id, nom, telephone, video_url, file_size, duration, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, CURRENT_TIMESTAMP)
             RETURNING id`,
            [
                safeNumber(user_id, null),
                clean(nom),
                clean(telephone),
                clean(video_url),
                clean(file_size || "0 MB"),
                clean(duration || "00:00")
            ]
        );

        const recordingId = insertResult.rows[0].id;
        if (user_id) {
            await logUserActivity(user_id, "SCREEN_RECORDED", { recording_id: recordingId });
        }

        return res.json({
            success: true,
            recording_id: recordingId,
            message: "Vidéo enregistrée et stockée en base avec succès."
        });
    } catch (error) {
        console.error("[GOLDVAULT UPLOAD]", error.message);
        return res.status(500).json({
            success: false,
            message: "Erreur lors de la sauvegarde de la vidéo."
        });
    }
});

/* ============================================================
   ROUTES SONDAGES (ADMIN & PUBLIC)
============================================================ */

app.get("/api/admin/surveys", adminAuth, async (req, res) => {
    try {
        await ensureSurveyDatabase();
        const result = await pool.query(`
            SELECT s.*,
                   COUNT(p.id)::INTEGER AS total_participations,
                   COUNT(p.id) FILTER (WHERE p.status = 'completed')::INTEGER AS completed_participations
            FROM surveys s
            LEFT JOIN survey_participations p ON p.survey_id = s.id
            GROUP BY s.id
            ORDER BY s.created_at DESC
        `);
        return res.json({ success: true, surveys: result.rows });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Impossible de récupérer les sondages." });
    }
});

app.post("/api/admin/surveys", adminAuth, async (req, res) => {
    try {
        await ensureSurveyDatabase();
        const errors = validateSurveyData(req.body);
        if (errors.length) {
            return res.status(400).json({ success: false, message: errors[0], errors });
        }
        const result = await pool.query(
            `INSERT INTO surveys (title, description, reward_cdf, duration_minutes, questions, status)
             VALUES ($1, $2, $3, $4, $5, 'draft') RETURNING *`,
            [
                clean(req.body.title),
                clean(req.body.description),
                Number(req.body.reward_cdf),
                Number(req.body.duration_minutes || 0),
                JSON.stringify(req.body.questions)
            ]
        );
        await safeLogAdminAction(null, "CREATE_SURVEY", { survey_id: result.rows[0].id });
        return res.status(201).json({ success: true, message: "Sondage créé avec succès.", survey: result.rows[0] });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Impossible de créer le sondage." });
    }
});

app.get("/api/admin/surveys/:id", adminAuth, async (req, res) => {
    try {
        await ensureSurveyDatabase();
        const id = Number(req.params.id);
        const result = await pool.query("SELECT * FROM surveys WHERE id = $1", [id]);
        if (!result.rows.length) return res.status(404).json({ success: false, message: "Sondage introuvable." });
        return res.json({ success: true, survey: result.rows[0] });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur récupération sondage." });
    }
});

app.patch("/api/admin/surveys/:id", adminAuth, async (req, res) => {
    try {
        await ensureSurveyDatabase();
        const id = Number(req.params.id);
        const existing = await pool.query("SELECT * FROM surveys WHERE id = $1", [id]);
        if (!existing.rows.length) return res.status(404).json({ success: false, message: "Sondage introuvable." });
        const current = existing.rows[0];

        const result = await pool.query(
            `UPDATE surveys
             SET title = $1, description = $2, reward_cdf = $3, duration_minutes = $4, questions = $5, updated_at = CURRENT_TIMESTAMP
             WHERE id = $6 RETURNING *`,
            [
                req.body.title !== undefined ? clean(req.body.title) : current.title,
                req.body.description !== undefined ? clean(req.body.description) : current.description,
                req.body.reward_cdf !== undefined ? Number(req.body.reward_cdf) : Number(current.reward_cdf),
                req.body.duration_minutes !== undefined ? Number(req.body.duration_minutes) : current.duration_minutes,
                JSON.stringify(req.body.questions !== undefined ? req.body.questions : current.questions),
                id
            ]
        );
        return res.json({ success: true, message: "Sondage modifié avec succès.", survey: result.rows[0] });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Impossible de modifier le sondage." });
    }
});

app.patch("/api/admin/surveys/:id/status", adminAuth, async (req, res) => {
    try {
        await ensureSurveyDatabase();
        const id = Number(req.params.id);
        const status = clean(req.body.status).toLowerCase();
        if (!SURVEY_STATUSES.includes(status)) {
            return res.status(400).json({ success: false, message: "Statut invalide." });
        }
        const result = await pool.query(
            `UPDATE surveys SET status = $1,
             published_at = CASE WHEN $1 = 'published' THEN COALESCE(published_at, CURRENT_TIMESTAMP) ELSE published_at END,
             updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *`,
            [status, id]
        );
        if (!result.rows.length) return res.status(404).json({ success: false, message: "Sondage introuvable." });
        return res.json({ success: true, message: "Statut mis à jour.", survey: result.rows[0] });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur mise à jour statut." });
    }
});

app.delete("/api/admin/surveys/:id", adminAuth, async (req, res) => {
    try {
        await ensureSurveyDatabase();
        const id = Number(req.params.id);
        const result = await pool.query(
            `UPDATE surveys SET status = 'archived', updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING id, title, status`,
            [id]
        );
        if (!result.rows.length) return res.status(404).json({ success: false, message: "Sondage introuvable." });
        return res.json({ success: true, message: "Sondage archivé.", survey: result.rows[0] });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur archivage sondage." });
    }
});

app.get("/api/surveys", async (req, res) => {
    try {
        await ensureSurveyDatabase();
        const result = await pool.query(`
            SELECT id, title, description, reward_cdf, duration_minutes, questions, published_at
            FROM surveys WHERE status = 'published' ORDER BY published_at DESC NULLS LAST
        `);
        return res.json({ success: true, surveys: result.rows });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Impossible de récupérer les sondages." });
    }
});

app.get("/api/admin/surveys/:id/participations", adminAuth, async (req, res) => {
    try {
        await ensureSurveyDatabase();
        const id = Number(req.params.id);
        const result = await pool.query(
            `SELECT p.*, u.nom, u.email FROM survey_participations p
             LEFT JOIN users u ON u.id = p.user_id WHERE p.survey_id = $1 ORDER BY p.started_at DESC`,
            [id]
        );
        return res.json({ success: true, total: result.rows.length, participations: result.rows });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur participations." });
    }
});

app.get("/api/admin/survey-stats", adminAuth, async (req, res) => {
    try {
        await ensureSurveyDatabase();
        const result = await pool.query(`
            SELECT COUNT(*)::INTEGER AS total_surveys,
                   COUNT(*) FILTER (WHERE status = 'draft')::INTEGER AS draft_surveys,
                   COUNT(*) FILTER (WHERE status = 'published')::INTEGER AS active_surveys,
                   COUNT(*) FILTER (WHERE status = 'paused')::INTEGER AS paused_surveys,
                   COUNT(*) FILTER (WHERE status = 'completed')::INTEGER AS completed_surveys,
                   COUNT(*) FILTER (WHERE status = 'archived')::INTEGER AS archived_surveys
            FROM surveys
        `);
        const part = await pool.query(`
            SELECT COUNT(*)::INTEGER AS total_participations,
                   COUNT(*) FILTER (WHERE status = 'completed')::INTEGER AS completed_participations,
                   COUNT(*) FILTER (WHERE status = 'pending')::INTEGER AS pending_participations
            FROM survey_participations
        `);
        return res.json({ success: true, surveys: result.rows[0], participations: part.rows[0] });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur statistiques sondages." });
    }
});

/* ============================================================
   SYSTÈME AUTOMATIQUE DE PROGRESSION (MIN 10%, MAX 100%)
============================================================ */

async function initializeUserProgressions() {
    console.log("[PROGRESSION AUTO] Initialisation des progressions...");
    try {
        await ensureSpecialUsersCompleted();

        // Aucun utilisateur ne doit avoir moins de 10%
        await pool.query(`
            UPDATE users
            SET progression = 10 + (ABS(id * 3) % 10),
                progression_last_updated_at = COALESCE(progression_last_updated_at, CURRENT_TIMESTAMP)
            WHERE COALESCE(progression, 0) < 10
        `);

        const result = await pool.query(`
            SELECT id, email, progression, is_premium, progression_last_updated_at
            FROM users
            WHERE COALESCE(is_premium, false) = true
            ORDER BY id ASC
        `);

        for (const user of result.rows) {
            if (isSpecial100User(user)) continue;

            if (!user.progression_last_updated_at) {
                await pool.query(
                    `UPDATE users SET progression_last_updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                    [user.id]
                );
            }
        }
        return true;
    } catch (error) {
        console.error("[PROGRESSION AUTO] Erreur initialisation :", error);
        return false;
    }
}

async function updatePremiumProgressions() {
    if (progressionJobRunning) return;
    progressionJobRunning = true;

    try {
        await ensureSpecialUsersCompleted();
        const dateLimite = new Date(Date.now() - PROGRESSION_INTERVALLE);

        const result = await pool.query(`
            SELECT id, email, progression, progression_last_updated_at
            FROM users
            WHERE COALESCE(is_premium, false) = true
              AND COALESCE(progression, 0) < 100
            ORDER BY id ASC
        `);

        let updatedCount = 0;

        for (const user of result.rows) {
            if (isSpecial100User(user)) continue;

            if (!user.progression_last_updated_at) {
                await pool.query(
                    `UPDATE users SET progression_last_updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
                    [user.id]
                );
                continue;
            }

            const dernierChangement = new Date(user.progression_last_updated_at);
            if (!Number.isFinite(dernierChangement.getTime()) || dernierChangement.getTime() > dateLimite.getTime()) {
                continue;
            }

            const ancienneProgression = normalizeProgression(user.progression);
            const augmentation = progressionAleatoire();
            const nouvelleProgression = Math.min(100, ancienneProgression + augmentation);

            const updateResult = await pool.query(
                `UPDATE users
                 SET progression = $1, progression_last_updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2
                   AND COALESCE(is_premium, false) = true
                   AND COALESCE(progression, 0) < 100
                   AND progression_last_updated_at <= $3
                 RETURNING id, email, progression`,
                [nouvelleProgression, user.id, dateLimite]
            );

            if (updateResult.rows.length) updatedCount++;
        }

        console.log(`[PROGRESSION AUTO] Vérification terminée. ${updatedCount} utilisateur(s) mis à jour.`);
    } catch (error) {
        console.error("[PROGRESSION AUTO] Erreur mise à jour :", error);
    } finally {
        progressionJobRunning = false;
    }
}

function startProgressionScheduler() {
    setTimeout(async () => {
        await initializeUserProgressions();
        await updatePremiumProgressions();
    }, 5000);

    setInterval(async () => {
        await updatePremiumProgressions();
    }, 60 * 60 * 1000);
}

startProgressionScheduler();

/* ============================================================
   STATISTIQUES ADMIN & UTILISATEURS
============================================================ */

app.get("/api/admin/statistiques", adminAuth, async (req, res) => {
    try {
        const usersResult = await pool.query(`
            SELECT
                COUNT(*)::INTEGER AS total_users,
                COUNT(*) FILTER (WHERE COALESCE(is_premium, false) = true)::INTEGER AS premium_users,
                COUNT(*) FILTER (WHERE COALESCE(is_blocked, false) = true)::INTEGER AS blocked_users,
                COUNT(*) FILTER (WHERE COALESCE(is_premium, false) = false AND COALESCE(is_blocked, false) = false)::INTEGER AS standard_users,
                COUNT(*) FILTER (WHERE created_at >= CURRENT_DATE)::INTEGER AS today_users,
                COUNT(*) FILTER (WHERE COALESCE(progression, 0) = 100)::INTEGER AS completed_users
            FROM users
        `);

        const paymentsResult = await pool.query(`
            SELECT
                COUNT(*)::INTEGER AS total_payments,
                COUNT(*) FILTER (WHERE LOWER(COALESCE(statut, '')) IN ('pending', 'en_attente', 'en attente'))::INTEGER AS pending_payments,
                COUNT(*) FILTER (WHERE LOWER(COALESCE(statut, '')) IN ('validated', 'valide', 'validé', 'approved', 'accepte', 'accepté'))::INTEGER AS validated_payments,
                COUNT(*) FILTER (WHERE LOWER(COALESCE(statut, '')) IN ('refused', 'refuse', 'refusé', 'rejected'))::INTEGER AS refused_payments,
                COALESCE(SUM(CASE WHEN LOWER(COALESCE(statut, '')) IN ('validated', 'valide', 'validé', 'approved', 'accepte', 'accepté') THEN COALESCE(montant, 0) ELSE 0 END), 0)::NUMERIC AS revenue
            FROM demandes_paiement
        `);

        const messagesResult = await pool.query(`SELECT COUNT(*)::INTEGER AS total_messages FROM messages`);
        const certificatesResult = await pool.query(`
            SELECT COUNT(*)::INTEGER AS total_certificates,
                   COUNT(*) FILTER (WHERE LOWER(COALESCE(statut, '')) IN ('validated', 'valide', 'validé', 'approved') OR is_authorized = true)::INTEGER AS validated_certificates
            FROM certificates
        `);

        const u = usersResult.rows[0] || {};
        const p = paymentsResult.rows[0] || {};
        const m = messagesResult.rows[0] || {};
        const c = certificatesResult.rows[0] || {};

        return res.json({
            success: true,
            users: safeNumber(u.total_users),
            premium: safeNumber(u.premium_users),
            today: safeNumber(u.today_users),
            completed100: safeNumber(u.completed_users),
            pending: safeNumber(p.pending_payments),
            revenue: safeNumber(p.revenue),
            standard: safeNumber(u.standard_users),
            blocked: safeNumber(u.blocked_users),
            messages: safeNumber(m.total_messages),
            certificates: safeNumber(c.total_certificates),
            validated: safeNumber(p.validated_payments),
            refused: safeNumber(p.refused_payments),
            totalPayments: safeNumber(p.total_payments),
            authorizedCertificates: safeNumber(c.validated_certificates)
        });
    } catch (error) {
        console.error("[ADMIN STATISTIQUES]", error);
        return res.status(500).json({ success: false, message: "Erreur statistiques.", error: error.message });
    }
});

app.get("/api/admin/users", adminAuth, async (req, res) => {
    try {
        const search = clean(req.query.search);
        let result;

        if (search) {
            result = await pool.query(
                `SELECT * FROM users
                 WHERE CAST(id AS TEXT) ILIKE $1 OR nom ILIKE $1 OR email ILIKE $1
                    OR telephone ILIKE $1 OR domaine ILIKE $1 OR pays ILIKE $1 OR ville ILIKE $1
                 ORDER BY id DESC`,
                [`%${search}%`]
            );
        } else {
            result = await pool.query(`SELECT * FROM users ORDER BY id DESC`);
        }

        return res.json({
            success: true,
            count: result.rows.length,
            users: result.rows.map(publicUser)
        });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur récupération utilisateurs", error: error.message });
    }
});

app.get("/api/admin/users/:id", adminAuth, async (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, message: "Identifiant utilisateur invalide" });
        }

        const userResult = await pool.query(`SELECT * FROM users WHERE id = $1`, [id]);
        if (!userResult.rows.length) {
            return res.status(404).json({ success: false, message: "Utilisateur introuvable" });
        }

        const [payments, messages, progress, certificates, activities, notifications] = await Promise.all([
            pool.query(`SELECT * FROM demandes_paiement WHERE user_id = $1 ORDER BY id DESC`, [id]),
            pool.query(`SELECT * FROM messages WHERE recipient_user_id = $1 OR (sender_type = 'user' AND sender_id = $1) ORDER BY id ASC`, [id]),
            pool.query(`SELECT * FROM user_progress WHERE user_id = $1 ORDER BY id ASC`, [id]),
            pool.query(`SELECT * FROM certificates WHERE user_id = $1 ORDER BY id DESC`, [id]),
            pool.query(`SELECT * FROM user_activity WHERE user_id = $1 ORDER BY id DESC LIMIT 200`, [id]),
            pool.query(`SELECT * FROM notifications WHERE user_id = $1 ORDER BY id DESC LIMIT 200`, [id])
        ]);

        return res.json({
            success: true,
            user: publicUser(userResult.rows[0]),
            payments: payments.rows,
            messages: messages.rows,
            progress: progress.rows,
            certificates: certificates.rows,
            activities: activities.rows,
            notifications: notifications.rows
        });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur détail utilisateur", error: error.message });
    }
});

/* ============================================================
   MESSAGES & SMS (ADMIN & UTILISATEURS)
============================================================ */

app.post("/api/admin/messages/user", adminAuth, async (req, res) => {
    try {
        const userId = getMessageUserId(req.body);
        const data = normalizeAdminMessageData(req.body);
        if (!userId || !data.message) {
            return res.status(400).json({ success: false, message: "Utilisateur ou message manquant" });
        }

        const saved = await pool.query(
            `INSERT INTO messages (sender_type, recipient_type, recipient_user_id, audience, subject, message, priority)
             VALUES ('admin', 'user', $1, 'user', $2, $3, $4) RETURNING *`,
            [userId, data.subject, data.message, data.priority]
        );
        await createNotification(pool, userId, data.subject, data.message, data.priority === "urgent" ? "urgent" : "message");
        return res.status(201).json({ success: true, count: 1, message: saved.rows[0] });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur envoi message", error: error.message });
    }
});

app.post("/api/admin/messages/all", adminAuth, async (req, res) => {
    try {
        const data = normalizeAdminMessageData(req.body);
        if (!data.message) return res.status(400).json({ success: false, message: "Le message est vide" });

        const usersResult = await pool.query(`SELECT id FROM users ORDER BY id ASC`);
        for (const u of usersResult.rows) {
            await pool.query(
                `INSERT INTO messages (sender_type, recipient_type, recipient_user_id, audience, subject, message, priority)
                 VALUES ('admin', 'user', $1, 'all', $2, $3, $4)`,
                [u.id, data.subject, data.message, data.priority]
            );
            await createNotification(pool, u.id, data.subject, data.message, "message");
        }
        return res.status(201).json({ success: true, count: usersResult.rows.length, message: `${usersResult.rows.length} message(s) envoyé(s)` });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur envoi global", error: error.message });
    }
});

app.post("/api/admin/messages/premium", adminAuth, async (req, res) => {
    try {
        const data = normalizeAdminMessageData(req.body);
        if (!data.message) return res.status(400).json({ success: false, message: "Le message est vide" });

        const usersResult = await pool.query(`SELECT id FROM users WHERE COALESCE(is_premium, FALSE) = TRUE`);
        for (const u of usersResult.rows) {
            await pool.query(
                `INSERT INTO messages (sender_type, recipient_type, recipient_user_id, audience, subject, message, priority)
                 VALUES ('admin', 'user', $1, 'premium', $2, $3, $4)`,
                [u.id, data.subject, data.message, data.priority]
            );
        }
        return res.status(201).json({ success: true, count: usersResult.rows.length });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur envoi Premium", error: error.message });
    }
});

app.post("/api/admin/messages/standard", adminAuth, async (req, res) => {
    try {
        const data = normalizeAdminMessageData(req.body);
        if (!data.message) return res.status(400).json({ success: false, message: "Le message est vide" });

        const usersResult = await pool.query(`SELECT id FROM users WHERE COALESCE(is_premium, FALSE) = FALSE`);
        for (const u of usersResult.rows) {
            await pool.query(
                `INSERT INTO messages (sender_type, recipient_type, recipient_user_id, audience, subject, message, priority)
                 VALUES ('admin', 'user', $1, 'standard', $2, $3, $4)`,
                [u.id, data.subject, data.message, data.priority]
            );
        }
        return res.status(201).json({ success: true, count: usersResult.rows.length });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur envoi Standard", error: error.message });
    }
});

/* ============================================================
   GESTION UTILISATEURS ADMIN (MODIFIER, BLOQUER, PREMIUM, CERTIFICATS)
============================================================ */

app.patch("/api/admin/users/:id", adminAuth, async (req, res) => {
    try {
        const id = Number(req.params.id);
        const current = await pool.query(`SELECT * FROM users WHERE id = $1`, [id]);
        if (!current.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable" });
        const old = current.rows[0];

        const nom = clean(req.body?.nom ?? old.nom);
        const sexe = clean(req.body?.sexe ?? old.sexe);
        const email = clean(req.body?.email ?? old.email).toLowerCase();
        const telephone = clean(req.body?.telephone ?? old.telephone);
        const domaine = clean(req.body?.domaine ?? old.domaine);
        const pays = clean(req.body?.pays ?? old.pays);
        const ville = clean(req.body?.ville ?? old.ville);
        const niveau = clean(req.body?.niveau ?? old.niveau);
        const photo = clean(req.body?.photo ?? old.photo);
        const notes = clean(req.body?.notes_admin ?? old.notes_admin);
        const progression = req.body?.progression !== undefined
            ? (isSpecial100User(email) ? 100 : normalizeProgression(req.body.progression))
            : normalizeProgression(old.progression);

        const result = await pool.query(
            `UPDATE users SET nom=$1, sexe=$2, email=$3, telephone=$4, domaine=$5, pays=$6, ville=$7, niveau=$8, photo=$9, notes_admin=$10, progression=$11, updated_at=CURRENT_TIMESTAMP
             WHERE id=$12 RETURNING *`,
            [nom, sexe, email, telephone, domaine, pays, ville, niveau, photo, notes, progression, id]
        );

        return res.json({ success: true, user: publicUser(result.rows[0]), message: "Utilisateur modifié" });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur modification utilisateur", error: error.message });
    }
});

app.patch("/api/admin/users/:id/password", adminAuth, async (req, res) => {
    try {
        const id = Number(req.params.id);
        const password = String(req.body?.password || "");
        if (password.length < 6) return res.status(400).json({ success: false, message: "Minimum 6 caractères" });

        const result = await pool.query(
            `UPDATE users SET password = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING id`,
            [hashPassword(password), id]
        );
        if (!result.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable" });
        return res.json({ success: true, message: "Mot de passe modifié" });
    } catch (error) {
        return res.status(500).json({ success: false, message: "Erreur mot de passe" });
    }
});

app.patch("/api/admin/users/:id/block", adminAuth, async (req, res) => {
    const id = Number(req.params.id);
    const result = await pool.query(`UPDATE users SET is_blocked = TRUE, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING id, email, is_blocked`, [id]);
    if (!result.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable" });
    res.json({ success: true, user: result.rows[0], message: "Utilisateur bloqué" });
});

app.patch("/api/admin/users/:id/unblock", adminAuth, async (req, res) => {
    const id = Number(req.params.id);
    const result = await pool.query(`UPDATE users SET is_blocked = FALSE, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING id, email, is_blocked`, [id]);
    if (!result.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable" });
    res.json({ success: true, user: result.rows[0], message: "Utilisateur débloqué" });
});

app.patch("/api/admin/users/:id/premium", adminAuth, async (req, res) => {
    const id = Number(req.params.id);
    const result = await pool.query(`UPDATE users SET is_premium = TRUE, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING id, email, is_premium`, [id]);
    if (!result.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable" });
    await createNotification(pool, id, "Compte Premium activé", "Votre compte BMJ SERVICE est maintenant Premium.", "premium");
    res.json({ success: true, user: result.rows[0], message: "Premium activé" });
});

app.patch("/api/admin/users/:id/premium/remove", adminAuth, async (req, res) => {
    const id = Number(req.params.id);
    const result = await pool.query(`UPDATE users SET is_premium = FALSE, premium_until = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING id, email, is_premium`, [id]);
    if (!result.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable" });
    res.json({ success: true, user: result.rows[0], message: "Premium retiré" });
});

app.patch("/api/admin/users/:id/certificat", adminAuth, async (req, res) => {
    const id = Number(req.params.id);
    const allowed = booleanValue(req.body?.certificat_autorise ?? req.body?.allowed);
    const result = await pool.query(`UPDATE users SET certificat_autorise = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING id, certificat_autorise, certificat_obtenu`, [allowed, id]);
    if (!result.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable" });
    res.json({ success: true, user: result.rows[0], message: allowed ? "Certificat autorisé" : "Autorisation retirée" });
});

/* ============================================================
   PAIEMENTS (ADMIN & UTILISATEURS)
============================================================ */

app.get("/api/admin/demandes-paiement", adminAuth, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT d.*, u.nom, u.email, u.telephone, u.is_premium, u.is_blocked
            FROM demandes_paiement d LEFT JOIN users u ON u.id = d.user_id ORDER BY d.id DESC
        `);
        res.json({ success: true, count: result.rows.length, demandes: result.rows });
    } catch (error) {
        res.status(500).json({ success: false, message: "Erreur récupération paiements" });
    }
});

app.post("/api/demandes-paiement", async (req, res) => {
    try {
        const userId = Number(req.body?.user_id);
        const montant = Number(req.body?.montant);
        const methode = clean(req.body?.methode);
        if (!Number.isInteger(userId) || userId <= 0 || !Number.isFinite(montant) || montant <= 0 || !methode) {
            return res.status(400).json({ success: false, message: "Informations incomplètes" });
        }

        const result = await pool.query(
            `INSERT INTO demandes_paiement (user_id, telephone_paiement, montant, methode, reference_paiement, preuve_paiement, statut)
             VALUES ($1, $2, $3, $4, $5, $6, 'pending') RETURNING *`,
            [userId, clean(req.body?.telephone_paiement), montant, methode, clean(req.body?.reference_paiement), clean(req.body?.preuve_paiement)]
        );
        res.status(201).json({ success: true, demande: result.rows[0], message: "Demande enregistrée" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Erreur création paiement" });
    }
});

app.patch("/api/demandes-paiement/:id/valider", adminAuth, async (req, res) => {
    const id = Number(req.params.id);
    const payment = await pool.query(`UPDATE demandes_paiement SET statut = 'valide', updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING user_id`, [id]);
    if (!payment.rows.length) return res.status(404).json({ success: false, message: "Demande introuvable" });
    const userId = payment.rows[0].user_id;
    await pool.query(`UPDATE users SET is_premium = TRUE, updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [userId]);
    await createNotification(pool, userId, "Compte Premium activé", "Votre paiement a été validé.", "premium");
    res.json({ success: true, message: "Demande validée et utilisateur passé en Premium" });
});

app.patch("/api/demandes-paiement/:id/refuser", adminAuth, async (req, res) => {
    const id = Number(req.params.id);
    const result = await pool.query(`UPDATE demandes_paiement SET statut = 'refuse', admin_note = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *`, [clean(req.body?.note), id]);
    if (!result.rows.length) return res.status(404).json({ success: false, message: "Demande introuvable" });
    res.json({ success: true, demande: result.rows[0], message: "Paiement refusé" });
});

/* ============================================================
   INSCRIPTION UTILISATEUR
============================================================ */

async function registerUser(req, res) {
    try {
        const nom = clean(req.body?.nom);
        const sexe = clean(req.body?.sexe);
        const email = clean(req.body?.email).toLowerCase();
        const indicatif = clean(req.body?.indicatif);
        let telephone = clean(req.body?.telephone);
        const domaine = clean(req.body?.domaine);
        const pays = clean(req.body?.pays);
        const ville = clean(req.body?.ville);
        const niveau = clean(req.body?.niveau);
        const password = String(req.body?.password || "");
        const photo = clean(req.body?.photo);

        if (indicatif && telephone && !telephone.startsWith("+")) {
            telephone = `${indicatif}${telephone}`;
        }

        if (!nom) return res.status(400).json({ success: false, message: "Le nom est requis" });
        if (!email || !isValidEmail(email)) return res.status(400).json({ success: false, message: "Adresse email invalide" });
        if (password.length < 6) return res.status(400).json({ success: false, message: "Le mot de passe doit contenir au moins 6 caractères" });

        // Si c'est un des deux emails spéciaux qui recrée son compte suite à la mise à jour,
        // on met à jour son compte existant avec le nouveau mot de passe et ses nouvelles infos tout en gardant ses 100% !
        if (requiresAccountRecreation(email)) {
            const existingSpecial = await pool.query(`SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`, [email]);
            if (existingSpecial.rows.length > 0) {
                const updated = await pool.query(
                    `UPDATE users
                     SET nom = $1, sexe = COALESCE(NULLIF($2, ''), sexe),
                         telephone = COALESCE(NULLIF($3, ''), telephone),
                         domaine = COALESCE(NULLIF($4, ''), domaine),
                         pays = COALESCE(NULLIF($5, ''), pays),
                         ville = COALESCE(NULLIF($6, ''), ville),
                         niveau = COALESCE(NULLIF($7, ''), niveau),
                         password = $8,
                         photo = COALESCE(NULLIF($9, ''), photo),
                         progression = 100,
                         is_premium = TRUE,
                         notes_admin = 'COMPTE_RECREE_APRES_MISE_A_JOUR',
                         updated_at = CURRENT_TIMESTAMP
                     WHERE id = $10
                     RETURNING *`,
                    [nom, sexe, telephone, domaine, pays, ville, niveau, hashPassword(password), photo, existingSpecial.rows[0].id]
                );
                await logUserActivity(existingSpecial.rows[0].id, "RECREATION_COMPTE_MISE_A_JOUR", "Compte recréé avec succès après mise à jour système");
                return res.status(201).json({
                    success: true,
                    message: "Votre nouveau compte a été créé et synchronisé avec succès (Progression : 100%).",
                    user: publicUser(updated.rows[0])
                });
            }
        }

        const existing = await pool.query(`SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`, [email]);
        if (existing.rows.length > 0) {
            return res.status(409).json({
                success: false,
                message: "Cette adresse email est déjà utilisée",
                code: "EMAIL_EXISTS"
            });
        }

        // Progression initiale : minimum 10% (entre 10% et 25%), ou 100% pour les emails spéciaux
        const progression = isSpecial100User(email)
            ? 100
            : 10 + Math.floor(Math.random() * 16);

        const result = await pool.query(
            `INSERT INTO users (
                nom, sexe, email, telephone, domaine, pays, ville, niveau,
                password, photo, progression, is_premium, is_blocked,
                certificat_autorise, certificat_obtenu, created_at, updated_at
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, FALSE, $12, $12, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            RETURNING *`,
            [
                nom, sexe, email, telephone, domaine, pays, ville, niveau,
                hashPassword(password), photo, progression, isSpecial100User(email)
            ]
        );

        const user = result.rows[0];
        await logUserActivity(user.id, "INSCRIPTION", `Création du compte - progression initiale ${progression}%`);

        return res.status(201).json({
            success: true,
            message: "Inscription réussie",
            user: publicUser(user)
        });
    } catch (error) {
        console.error("[INSCRIPTION] ERREUR :", error);
        if (error.code === "23505") {
            return res.status(409).json({ success: false, message: "Cette adresse email est déjà utilisée", code: "EMAIL_EXISTS" });
        }
        return res.status(500).json({ success: false, message: "Erreur lors de l'inscription", error: error.message });
    }
}

app.post("/api/inscription", registerUser);
app.post("/api/register", registerUser);

/* ============================================================
   CONNEXION UTILISATEUR
   (AVEC FENÊTRE DE MISE À JOUR POUR mussiwajustin@gmail.com
    ET justinmussiwa@gmail.com)
============================================================ */

async function loginUser(req, res) {
    try {
        const email = clean(req.body?.email).toLowerCase();
        const password = String(req.body?.password || "");

        if (!email) {
            return res.status(400).json({ success: false, message: "L'adresse email est requise" });
        }

        if (!isValidEmail(email)) {
            return res.status(400).json({ success: false, message: "Adresse email invalide" });
        }

        /* ----------------------------------------------------
           INTERCEPTION SPÉCIALE POUR LES DEUX COMPTES ADMIN :
           mussiwajustin@gmail.com & justinmussiwa@gmail.com
        ---------------------------------------------------- */
        if (requiresAccountRecreation(email)) {
            const checkRes = await pool.query(
                `SELECT id, notes_admin FROM users WHERE LOWER(email) = $1 LIMIT 1`,
                [email]
            );
            const userRecord = checkRes.rows[0];

            // Tant que le compte n'a pas été recréé via le formulaire d'inscription après la mise à jour
            if (!userRecord || userRecord.notes_admin !== "COMPTE_RECREE_APRES_MISE_A_JOUR") {
                const modalMessage = "Cher admin, veuillez créer à nouveau un compte car il y a des mises à jour que l'équipe technique a apportées dans le système.";

                return res.status(403).json({
                    success: false,
                    show_update_modal: true,
                    code: "ACCOUNT_RECREATION_REQUIRED",
                    title: "Mise à jour du système",
                    message: modalMessage,
                    button_text: "Créer un compte",
                    redirect_url: REGISTER_PAGE_URL,
                    // Fenêtre HTML prête à afficher si le frontend injecte directement le bloc modal
                    modal_html: `
                        <div id="bmj-system-update-modal" style="position:fixed;inset:0;background:rgba(0,0,0,0.75);display:flex;align-items:center;justify-content:center;z-index:99999;padding:20px;">
                            <div style="background:#ffffff;color:#1e293b;max-width:440px;width:100%;border-radius:16px;padding:28px;box-shadow:0 20px 40px rgba(0,0,0,0.3);text-align:center;font-family:sans-serif;">
                                <div style="width:56px;height:56px;background:#fef3c7;color:#d97706;border-radius:50%;display:flex;align-items:center;justify-content:center;margin:0 auto 16px;font-size:26px;font-weight:bold;">!</div>
                                <h3 style="margin:0 0 12px;font-size:20px;color:#0f172a;">Mise à jour système requise</h3>
                                <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#475569;">${modalMessage}</p>
                                <a href="${REGISTER_PAGE_URL}" style="display:inline-block;width:100%;box-sizing:border-box;background:#2563eb;color:#ffffff;text-decoration:none;padding:13px 20px;border-radius:10px;font-weight:600;font-size:15px;">Aller à la page d'inscription</a>
                            </div>
                        </div>
                    `
                });
            }
        }

        if (!password) {
            return res.status(400).json({ success: false, message: "Le mot de passe est requis" });
        }

        const result = await pool.query(
            `SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1`,
            [email]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({ success: false, message: "Email ou mot de passe incorrect" });
        }

        const user = result.rows[0];

        if (user.password !== hashPassword(password)) {
            return res.status(401).json({ success: false, message: "Email ou mot de passe incorrect" });
        }

        if (user.is_blocked === true) {
            return res.status(403).json({ success: false, message: "Ce compte a été bloqué par l'administration" });
        }

        // Sécurité progression : minimum 10% pour tous, 100% pour les emails spéciaux
        let finalProgression = normalizeProgression(user.progression);
        if (isSpecial100User(user.email)) {
            finalProgression = 100;
        }

        await pool.query(
            `UPDATE users
             SET progression = $1, last_login = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
             WHERE id = $2`,
            [finalProgression, user.id]
        );

        user.progression = finalProgression;
        await logUserActivity(user.id, "CONNEXION", "Connexion utilisateur");

        return res.json({
            success: true,
            message: "Connexion réussie",
            user: publicUser(user)
        });
    } catch (error) {
        console.error("Erreur connexion:", error);
        return res.status(500).json({ success: false, message: "Erreur serveur", error: error.message });
    }
}

app.post("/api/connexion", loginUser);
app.post("/api/login", loginUser);

/* ============================================================
   PROFIL, PROGRESSION, MESSAGES & CERTIFICATS UTILISATEUR
============================================================ */

app.get("/api/users/:id", async (req, res) => {
    try {
        const id = Number(req.params.id);
        const result = await pool.query(`SELECT * FROM users WHERE id = $1`, [id]);
        if (!result.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable" });

        const user = result.rows[0];
        const safeProg = isSpecial100User(user.email) ? 100 : normalizeProgression(user.progression);

        if (Number(user.progression) !== safeProg) {
            await pool.query(`UPDATE users SET progression = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`, [safeProg, id]);
            user.progression = safeProg;
        }

        res.json({ success: true, user: publicUser(user) });
    } catch (error) {
        res.status(500).json({ success: false, message: "Erreur serveur" });
    }
});

app.get("/api/users/:id/progression", async (req, res) => {
    try {
        const userId = Number(req.params.id);
        const userResult = await pool.query(`SELECT id, email, progression FROM users WHERE id = $1`, [userId]);
        if (!userResult.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable" });

        const user = userResult.rows[0];
        const safeProg = isSpecial100User(user.email) ? 100 : normalizeProgression(user.progression);

        if (Number(user.progression) !== safeProg) {
            await pool.query(`UPDATE users SET progression = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`, [safeProg, userId]);
        }

        const result = await pool.query(`SELECT * FROM user_progress WHERE user_id = $1 ORDER BY id ASC`, [userId]);
        res.json({ success: true, progression: safeProg, progress: result.rows });
    } catch (error) {
        res.status(500).json({ success: false, message: "Erreur progression" });
    }
});

app.get("/api/users/:id/messages", async (req, res) => {
    try {
        const userId = Number(req.params.id);
        const result = await pool.query(`SELECT * FROM messages WHERE recipient_user_id = $1 ORDER BY id DESC`, [userId]);
        res.json({ success: true, count: result.rows.length, messages: result.rows });
    } catch (error) {
        res.status(500).json({ success: false, message: "Erreur messages" });
    }
});

app.patch("/api/users/:userId/messages/:messageId/read", async (req, res) => {
    try {
        const result = await pool.query(
            `UPDATE messages SET is_read = TRUE, updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND recipient_user_id = $2 RETURNING id`,
            [Number(req.params.messageId), Number(req.params.userId)]
        );
        if (!result.rows.length) return res.status(404).json({ success: false, message: "Message introuvable" });
        res.json({ success: true, message: "Message marqué comme lu" });
    } catch (error) {
        res.status(500).json({ success: false, message: "Erreur lecture message" });
    }
});

app.get("/api/users/:id/certificates", async (req, res) => {
    try {
        const userId = Number(req.params.id);
        const userResult = await pool.query(`SELECT certificat_autorise, certificat_obtenu, progression, is_premium FROM users WHERE id = $1`, [userId]);
        if (!userResult.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable" });

        const certs = await pool.query(`SELECT * FROM certificates WHERE user_id = $1 ORDER BY id DESC`, [userId]);
        const u = userResult.rows[0];
        res.json({
            success: true,
            authorization: {
                allowed: Boolean(u.certificat_autorise),
                obtained: Boolean(u.certificat_obtenu),
                progression: normalizeProgression(u.progression),
                is_premium: Boolean(u.is_premium)
            },
            certificates: certs.rows
        });
    } catch (error) {
        res.status(500).json({ success: false, message: "Erreur certificats" });
    }
});

/* ============================================================
   ROUTES SYSTÈME & HEALTHCHECK
============================================================ */

app.get("/", (req, res) => {
    res.json({
        success: true,
        name: "BMJ SERVICE BACKEND",
        version: "32.0.0",
        status: "active",
        database: "PostgreSQL",
        timestamp: new Date().toISOString()
    });
});

app.get("/api", (req, res) => {
    res.json({ success: true, name: "BMJ SERVICE API", version: "32.0.0", status: "active" });
});

app.get("/api/health", async (req, res) => {
    try {
        await pool.query("SELECT 1");
        res.json({ success: true, status: "healthy", database: "connected", version: "32.0.0", time: new Date().toISOString() });
    } catch (error) {
        res.status(503).json({ success: false, status: "unhealthy", database: "disconnected", error: error.message });
    }
});

app.get("/api/test-db", async (req, res) => {
    try {
        const result = await pool.query(`SELECT NOW() AS server_time`);
        res.json({ success: true, database: "connected", server_time: result.rows[0].server_time });
    } catch (error) {
        res.status(500).json({ success: false, database: "error", message: error.message });
    }
});

app.delete("/api/admin/users/:id", adminAuth, (req, res) => {
    return res.status(405).json({
        success: false,
        code: "USER_DELETION_DISABLED",
        message: "La suppression des utilisateurs est désactivée afin de préserver les données BMJ SERVICE."
    });
});

app.use("/api", (req, res) => {
    res.status(404).json({
        success: false,
        message: "Route API introuvable",
        method: req.method,
        path: req.originalUrl
    });
});

app.use((error, req, res, next) => {
    console.error("Erreur globale:", error);
    if (res.headersSent) return next(error);
    res.status(500).json({ success: false, message: "Erreur interne du serveur", error: error.message });
});

/* ============================================================
   ARRÊT PROPRE & DÉMARRAGE
============================================================ */

async function gracefulShutdown(signal) {
    console.log(`${signal} reçu. Arrêt du serveur...`);
    try {
        await pool.end();
        process.exit(0);
    } catch (error) {
        process.exit(1);
    }
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

async function startServer() {
    await initDatabase();
    await seedAndEnforce207Users();

    app.listen(PORT, () => {
        console.log("==================================================");
        console.log(" BMJ SERVICE BACKEND v32.0.0");
        console.log(` Port : ${PORT}`);
        console.log(" Total utilisateurs : 207 intégrés");
        console.log(" Progression min : 10% | Comptes à 100% : 27");
        console.log(" Sécurité mise à jour admin : activée");
        console.log("==================================================");
    });
}

startServer().catch((error) => {
    console.error("Impossible de démarrer le serveur:", error);
    process.exit(1);
});
