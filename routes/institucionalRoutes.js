import express from "express";
import pool from "../config/db.js";
import jwt from "jsonwebtoken";
import logger from "../utils/logger.js";

const router = express.Router();
const CTX = "InstitucionalService";

// ─────────────────────────────────────────────────────────────
// MIDDLEWARE: Verificar JWT + blacklist (reutiliza la lógica
// existente del proyecto sin depender del archivo externo,
// ya que su import relativo podría cambiar)
// ─────────────────────────────────────────────────────────────
const requireAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return res.status(401).json({ error: "Token no proporcionado." });
    }
    const token = authHeader.split(" ")[1];

    const [blacklisted] = await pool.query(
      "SELECT id FROM token_blacklist WHERE token = ? LIMIT 1",
      [token]
    );
    if (blacklisted.length > 0) {
      return res.status(401).json({ error: "Sesión inválida.", revoked: true });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (e) {
      if (e.name === "TokenExpiredError") {
        return res.status(401).json({ error: "Sesión expirada.", expired: true });
      }
      return res.status(401).json({ error: "Token inválido." });
    }

    req.user = decoded;
    next();
  } catch (err) {
    logger.error("Error en middleware institucional", { context: CTX, error: err.message });
    return res.status(500).json({ error: "Error de autenticación." });
  }
};

// Solo rol 1 = Administrador
const requireAdmin = (req, res, next) => {
  if (req.user?.role_id !== 1) {
    logger.warn("Acceso denegado a información institucional", {
      context: CTX,
      userId: req.user?.id,
      role: req.user?.role_id,
      ip: req.ip,
    });
    return res.status(403).json({ error: "Acceso denegado: se requiere rol Administrador." });
  }
  next();
};

// ─────────────────────────────────────────────────────────────
// GET /api/institucional  — PÚBLICO (sin auth)
// Devuelve los datos institucionales. No expone RFC ni
// información sensible interna.
// ─────────────────────────────────────────────────────────────
router.get("/", async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT
        nombre_empresa,
        slogan,
        anio_fundacion,
        razon_social,
        historia,
        mision,
        vision,
        valores,
        telefono,
        email_contacto,
        direccion,
        horarios,
        facebook,
        instagram,
        whatsapp,
        updated_at
      FROM informacion_institucional
      LIMIT 1
    `);

    if (!rows.length) {
      return res.status(404).json({ error: "Información institucional no encontrada." });
    }

    res.json({ data: rows[0] });
  } catch (err) {
    logger.error("Error al obtener información institucional", { context: CTX, error: err.message });
    res.status(500).json({ error: "Error al obtener la información." });
  }
});

// ─────────────────────────────────────────────────────────────
// GET /api/institucional/admin  — SOLO ADMIN
// Igual que el anterior pero incluye RFC y quién actualizó.
// ─────────────────────────────────────────────────────────────
router.get("/admin", requireAuth, requireAdmin, async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT
        i.*,
        u.first_name,
        u.last_name,
        u.username
      FROM informacion_institucional i
      LEFT JOIN users u ON u.id = i.actualizado_por
      LIMIT 1
    `);

    if (!rows.length) {
      return res.status(404).json({ error: "Información institucional no encontrada." });
    }

    res.json({ data: rows[0] });
  } catch (err) {
    logger.error("Error al obtener info admin", { context: CTX, error: err.message });
    res.status(500).json({ error: "Error al obtener la información." });
  }
});

// ─────────────────────────────────────────────────────────────
// PUT /api/institucional  — SOLO ADMIN
// Actualiza TODOS los campos en el único registro.
// Validaciones básicas para evitar inyecciones de datos.
// ─────────────────────────────────────────────────────────────
router.put("/", requireAuth, requireAdmin, async (req, res) => {
  try {
    const {
      nombre_empresa,
      slogan,
      anio_fundacion,
      rfc,
      razon_social,
      historia,
      mision,
      vision,
      valores,
      telefono,
      email_contacto,
      direccion,
      horarios,
      facebook,
      instagram,
      whatsapp,
    } = req.body;

    // Validaciones mínimas
    if (!nombre_empresa || nombre_empresa.trim().length < 2) {
      return res.status(400).json({ error: "El nombre de la empresa es requerido." });
    }
    if (email_contacto && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email_contacto)) {
      return res.status(400).json({ error: "El email de contacto no es válido." });
    }
    if (anio_fundacion) {
      const year = parseInt(anio_fundacion);
      if (isNaN(year) || year < 1900 || year > new Date().getFullYear()) {
        return res.status(400).json({ error: "El año de fundación no es válido." });
      }
    }

    const [result] = await pool.query(
      `UPDATE informacion_institucional SET
        nombre_empresa   = ?,
        slogan           = ?,
        anio_fundacion   = ?,
        rfc              = ?,
        razon_social     = ?,
        historia         = ?,
        mision           = ?,
        vision           = ?,
        valores          = ?,
        telefono         = ?,
        email_contacto   = ?,
        direccion        = ?,
        horarios         = ?,
        facebook         = ?,
        instagram        = ?,
        whatsapp         = ?,
        actualizado_por  = ?
      LIMIT 1`,
      [
        nombre_empresa?.trim()   || null,
        slogan?.trim()           || null,
        anio_fundacion           || null,
        rfc?.trim()              || null,
        razon_social?.trim()     || null,
        historia?.trim()         || null,
        mision?.trim()           || null,
        vision?.trim()           || null,
        valores?.trim()          || null,
        telefono?.trim()         || null,
        email_contacto?.trim()   || null,
        direccion?.trim()        || null,
        horarios?.trim()         || null,
        facebook?.trim()         || null,
        instagram?.trim()        || null,
        whatsapp?.trim()         || null,
        req.user.id,
      ]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ error: "No se encontró el registro para actualizar." });
    }

    logger.info("Información institucional actualizada", {
      context: CTX,
      userId: req.user.id,
      username: req.user.username,
    });

    // Devolver los datos actualizados
    const [updated] = await pool.query(
      "SELECT * FROM informacion_institucional LIMIT 1"
    );

    res.json({
      mensaje: "Información institucional actualizada correctamente.",
      data: updated[0],
    });
  } catch (err) {
    logger.error("Error al actualizar información institucional", {
      context: CTX,
      error: err.message,
      userId: req.user?.id,
    });
    res.status(500).json({ error: "Error al actualizar la información." });
  }
});

export default router;
