"use strict";

const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const { Pool } = require("pg");

const app = express();

const PORT = Number(process.env.PORT) || 10000;

const DATABASE_URL = String(
    process.env.DATABASE_URL ||
    "postgresql://bmjservice2027_yljg_user:0t9JP6PJ0F3cuxCa79DMg1Mnj62EpLgD@dpg-dcpt4ggn74is73e2d2jg-a.oregon-postgres.render.com/bmjservice2027_yljg"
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

const adminTokens = new Map();
let dbReady = false;

app.use(
    cors({
        origin: true,
        credentials: true,
        methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization", "Accept", "x-admin-token"]
    })
);
app.options("*", cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));

const pool = new Pool({
    connectionString: DATABASE_URL,
    ssl: { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 15000
});

pool.on("error", (err) => {
    console.error("[PG POOL]", err.message);
});

function clean(v) {
    return v === undefined || v === null ? "" : String(v).trim();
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

function normalizeProgression(val) {
    const n = Number.parseInt(val, 10);
    if (!Number.isFinite(n)) return 10;
    return Math.min(100, Math.max(10, n));
}

function isSpecial100User(email) {
    return EMAILS_UTILISATEURS_100.includes(clean(email).toLowerCase());
}

function requiresAccountRecreation(email) {
    return EMAILS_RECREATION_COMPTE.includes(clean(email).toLowerCase());
}

function publicUser(u) {
    if (!u) return null;
    return {
        id: u.id,
        nom: u.nom,
        sexe: u.sexe,
        email: u.email,
        telephone: u.telephone,
        domaine: u.domaine,
        pays: u.pays,
        ville: u.ville,
        niveau: u.niveau,
        photo: u.photo || "images/user.png",
        progression: normalizeProgression(u.progression),
        is_premium: Boolean(u.is_premium),
        is_blocked: Boolean(u.is_blocked),
        certificat_autorise: Boolean(u.certificat_autorise),
        certificat_obtenu: Boolean(u.certificat_obtenu),
        premium_until: u.premium_until,
        last_login: u.last_login,
        created_at: u.created_at
    };
}

function getAdminToken(req) {
    const auth = clean(req.headers.authorization);
    if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
    return clean(req.headers["x-admin-token"]) || clean(req.query.token);
}

function adminAuth(req, res, next) {
    const token = getAdminToken(req);
    if (!token) return res.status(401).json({ success: false, message: "Token administrateur manquant." });
    const info = adminTokens.get(tokenHash(token));
    if (!info) return res.status(403).json({ success: false, message: "Token administrateur invalide." });
    req.admin = info;
    req.adminToken = token;
    next();
}

async function initDatabase() {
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
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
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
            CREATE TABLE IF NOT EXISTS messages (
                id SERIAL PRIMARY KEY,
                sender_type TEXT,
                recipient_user_id INTEGER,
                audience TEXT,
                subject TEXT,
                message TEXT,
                priority TEXT DEFAULT 'normal',
                is_read BOOLEAN DEFAULT false,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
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

        await client.query(`CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`);
        await client.query("COMMIT");
        dbReady = true;
        console.log("[DB] Tables prêtes sur BMJ SERVICE 2027.");
    } catch (err) {
        await client.query("ROLLBACK");
        throw err;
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
            `INSERT INTO users (nom, sexe, email, telephone, domaine, pays, ville, niveau, password, progression, is_premium, certificat_autorise, certificat_obtenu)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,100,TRUE,TRUE,TRUE)
             ON CONFLICT (email) DO NOTHING`,
            [nom, sexe, email, tel, domaine, pays, ville, niveau, defaultHash]
        );
    }

    const { rows } = await pool.query(`SELECT COUNT(*)::INTEGER AS total FROM users`);
    const current = rows[0].total;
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
    console.log("[SEED] Base synchronisée à 207 utilisateurs.");
}

app.get("/", (req, res) => {
    res.json({
        success: true,
        service: "BMJ SERVICE BACKEND",
        database_ready: dbReady,
        timestamp: new Date().toISOString()
    });
});

app.get("/api/health", async (req, res) => {
    try {
        await pool.query("SELECT 1");
        dbReady = true;
        res.json({ success: true, status: "ok", database: "connected" });
    } catch (err) {
        res.status(503).json({ success: false, status: "degraded", database: "error", message: err.message });
    }
});

async function registerUser(req, res) {
    try {
        const nom = clean(req.body?.nom);
        const email = clean(req.body?.email).toLowerCase();
        const password = String(req.body?.password || "");

        if (!nom || !isValidEmail(email) || password.length < 6) {
            return res.status(400).json({ success: false, message: "Nom, email valide et mot de passe (6+ caractères) requis." });
        }

        const telephone = clean(req.body?.telephone);
        const sexe = clean(req.body?.sexe);
        const domaine = clean(req.body?.domaine);
        const pays = clean(req.body?.pays) || "RDC";
        const ville = clean(req.body?.ville);
        const niveau = clean(req.body?.niveau) || "Débutant";
        const photo = clean(req.body?.photo);
        const special = isSpecial100User(email);
        const progression = special ? 100 : 10 + Math.floor(Math.random() * 16);

        if (requiresAccountRecreation(email)) {
            const existing = await pool.query(`SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`, [email]);
            if (existing.rows.length > 0) {
                const updated = await pool.query(
                    `UPDATE users
                     SET nom = $1, sexe = COALESCE(NULLIF($2,''), sexe), telephone = COALESCE(NULLIF($3,''), telephone),
                         domaine = COALESCE(NULLIF($4,''), domaine), pays = $5, ville = COALESCE(NULLIF($6,''), ville),
                         niveau = $7, password = $8, photo = COALESCE(NULLIF($9,''), photo),
                         progression = 100, is_premium = TRUE, notes_admin = 'COMPTE_RECREE_APRES_MISE_A_JOUR',
                         updated_at = CURRENT_TIMESTAMP
                     WHERE id = $10 RETURNING *`,
                    [nom, sexe, telephone, domaine, pays, ville, niveau, hashPassword(password), photo, existing.rows[0].id]
                );
                return res.status(201).json({ success: true, message: "Compte recréé avec succès.", user: publicUser(updated.rows[0]) });
            }
        }

        const dup = await pool.query(`SELECT id FROM users WHERE LOWER(email) = $1 LIMIT 1`, [email]);
        if (dup.rows.length > 0) {
            return res.status(409).json({ success: false, message: "Cette adresse email est déjà utilisée." });
        }

        const created = await pool.query(
            `INSERT INTO users (nom, sexe, email, telephone, domaine, pays, ville, niveau, password, photo, progression, is_premium, certificat_autorise, certificat_obtenu)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$12,$12) RETURNING *`,
            [nom, sexe, email, telephone, domaine, pays, ville, niveau, hashPassword(password), photo, progression, special]
        );

        return res.status(201).json({ success: true, message: "Inscription réussie.", user: publicUser(created.rows[0]) });
    } catch (err) {
        console.error("[REGISTER]", err.message);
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
                    redirect_url: REGISTER_PAGE_URL,
                    modal_html: `
                        <div id="bmj-system-update-modal" style="position:fixed;inset:0;background:rgba(0,0,0,0.75);display:flex;align-items:center;justify-content:center;z-index:99999;padding:20px;">
                            <div style="background:#fff;color:#1e293b;max-width:440px;width:100%;border-radius:16px;padding:28px;text-align:center;font-family:sans-serif;">
                                <h3 style="margin:0 0 12px;color:#0f172a;">Mise à jour système requise</h3>
                                <p style="margin:0 0 22px;color:#475569;line-height:1.6;">${msg}</p>
                                <a href="${REGISTER_PAGE_URL}" style="display:block;background:#145A86;color:#fff;text-decoration:none;padding:13px;border-radius:10px;font-weight:600;">Créer un nouveau compte</a>
                            </div>
                        </div>
                    `
                });
            }
        }

        if (!password) {
            return res.status(400).json({ success: false, message: "Le mot de passe est requis." });
        }

        const found = await pool.query(`SELECT * FROM users WHERE LOWER(email) = $1 LIMIT 1`, [email]);
        if (!found.rows.length) {
            return res.status(401).json({ success: false, message: "Email ou mot de passe incorrect." });
        }

        const user = found.rows[0];
        if (user.password !== hashPassword(password)) {
            return res.status(401).json({ success: false, message: "Email ou mot de passe incorrect." });
        }

        if (user.is_blocked) {
            return res.status(403).json({ success: false, message: "Ce compte est bloqué par l'administration." });
        }

        const progression = isSpecial100User(user.email) ? 100 : normalizeProgression(user.progression);
        await pool.query(
            `UPDATE users SET progression = $1, last_login = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
            [progression, user.id]
        );
        user.progression = progression;

        return res.json({ success: true, message: "Connexion réussie.", user: publicUser(user) });
    } catch (err) {
        console.error("[LOGIN]", err.message);
        return res.status(500).json({ success: false, message: "Erreur serveur lors de la connexion." });
    }
}

app.post("/api/connexion", loginUser);
app.post("/api/login", loginUser);

app.post("/api/admin/login", (req, res) => {
    const email = clean(req.body?.email).toLowerCase();
    const password = String(req.body?.password || "");
    if (email !== ADMIN_EMAIL || password !== ADMIN_PASSWORD) {
        return res.status(401).json({ success: false, message: "Identifiants administrateur incorrects." });
    }
    const token = createToken();
    adminTokens.set(tokenHash(token), { email, createdAt: Date.now() });
    return res.json({ success: true, token, admin: { email } });
});

app.get("/api/admin/users", adminAuth, async (req, res) => {
    const rows = await pool.query(`SELECT * FROM users ORDER BY id DESC`);
    res.json({ success: true, count: rows.rows.length, users: rows.rows.map(publicUser) });
});

app.get("/api/users/:id", async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, message: "ID invalide." });
    const rows = await pool.query(`SELECT * FROM users WHERE id = $1`, [id]);
    if (!rows.rows.length) return res.status(404).json({ success: false, message: "Utilisateur introuvable." });
    res.json({ success: true, user: publicUser(rows.rows[0]) });
});

async function bootstrapDb(attempt = 1) {
    try {
        await initDatabase();
        await seedUsersIfNeeded();
    } catch (err) {
        console.error(`[DB RETRY ${attempt}]`, err.message);
        if (attempt < 5) setTimeout(() => bootstrapDb(attempt + 1), 5000);
    }
}

app.listen(PORT, "0.0.0.0", () => {
    console.log(`[SERVER] BMJ SERVICE lancé sur le port ${PORT}`);
    bootstrapDb();
});
