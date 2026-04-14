// routes/dbMonitorRoutes.js
import express from "express";
import pool from "../config/db.js";
import logger from "../utils/logger.js";
import { verifyToken } from "../config/middlewares/authMiddleware.js";

const CTX = "DBMonitorService";
const router = express.Router();

// ==========================================
// 🛡️ MIDDLEWARE: Solo admins pueden acceder
// ==========================================
const soloAdmin = (req, res, next) => {
  if (req.user?.role_id !== 1) {
    logger.warn("Acceso denegado al monitor de BD", {
      context: CTX, userId: req.user?.id, role_id: req.user?.role_id,
    });
    return res.status(403).json({ error: "Acceso denegado. Se requiere rol de administrador." });
  }
  next();
};

// Aplicar autenticación y autorización a TODAS las rutas de este router
router.use(verifyToken, soloAdmin);

// ==========================================
// 📊 RUTA 1: ESTADO GENERAL DE LA BASE DE DATOS
// ==========================================
router.get("/status", async (req, res) => {
  try {
    logger.info("Consultando estado de la base de datos", {
      context: CTX,
      user: req.user?.id,
    });

    const poolStatus = {
      connectionLimit: pool.pool.config.connectionLimit,
      acquireTimeout: pool.pool.config.acquireTimeout,
      waitForConnections: pool.pool.config.waitForConnections,
      queueLimit: pool.pool.config.queueLimit,
    };

    const connection = await pool.getConnection();

    const [globalStatus] = await connection.query(`
      SHOW GLOBAL STATUS WHERE Variable_name IN (
        'Threads_connected','Threads_running','Max_used_connections',
        'Uptime','Questions','Slow_queries','Aborted_clients',
        'Aborted_connects','Bytes_received','Bytes_sent',
        'Com_select','Com_insert','Com_update','Com_delete',
        'Table_locks_waited','Innodb_buffer_pool_reads',
        'Innodb_buffer_pool_read_requests','Innodb_rows_read',
        'Innodb_rows_inserted','Innodb_rows_updated','Innodb_rows_deleted'
      )
    `);

    const [globalVars] = await connection.query(`
      SHOW GLOBAL VARIABLES WHERE Variable_name IN (
        'max_connections','innodb_buffer_pool_size','query_cache_size',
        'wait_timeout','interactive_timeout','version','hostname','datadir'
      )
    `);

    connection.release();

    const statusMap = {};
    globalStatus.forEach((row) => { statusMap[row.Variable_name] = row.Value; });

    const varsMap = {};
    globalVars.forEach((row) => { varsMap[row.Variable_name] = row.Value; });

    const bufferPoolReads = parseInt(statusMap.Innodb_buffer_pool_reads) || 0;
    const bufferPoolReadReqs = parseInt(statusMap.Innodb_buffer_pool_read_requests) || 1;
    const bufferHitRate = ((1 - bufferPoolReads / bufferPoolReadReqs) * 100).toFixed(2);

    const uptimeSeconds = parseInt(statusMap.Uptime) || 0;
    const uptimeDias = Math.floor(uptimeSeconds / 86400);
    const uptimeHoras = Math.floor((uptimeSeconds % 86400) / 3600);
    const uptimeMinutos = Math.floor((uptimeSeconds % 3600) / 60);

    // Ocultar datos sensibles del servidor
    res.json({
      conexion: {
        estado: "conectado",
        version: varsMap.version,
        uptime_segundos: uptimeSeconds,
        uptime_formateado: `${uptimeDias}d ${uptimeHoras}h ${uptimeMinutos}m`,
      },
      conexiones: {
        activas: parseInt(statusMap.Threads_connected) || 0,
        en_ejecucion: parseInt(statusMap.Threads_running) || 0,
        maximo_usado: parseInt(statusMap.Max_used_connections) || 0,
        limite_maximo: parseInt(varsMap.max_connections) || 0,
        abortadas_clientes: parseInt(statusMap.Aborted_clients) || 0,
        abortadas_conexion: parseInt(statusMap.Aborted_connects) || 0,
        pool_limite: poolStatus.connectionLimit,
      },
      rendimiento: {
        consultas_totales: parseInt(statusMap.Questions) || 0,
        consultas_lentas: parseInt(statusMap.Slow_queries) || 0,
        bloqueos_tablas: parseInt(statusMap.Table_locks_waited) || 0,
        buffer_pool_hit_rate: parseFloat(bufferHitRate),
        buffer_pool_size_mb: Math.round(parseInt(varsMap.innodb_buffer_pool_size) / 1024 / 1024),
      },
      trafico: {
        bytes_recibidos: parseInt(statusMap.Bytes_received) || 0,
        bytes_enviados: parseInt(statusMap.Bytes_sent) || 0,
        mb_recibidos: (parseInt(statusMap.Bytes_received) / 1024 / 1024).toFixed(2),
        mb_enviados: (parseInt(statusMap.Bytes_sent) / 1024 / 1024).toFixed(2),
      },
      operaciones: {
        selects: parseInt(statusMap.Com_select) || 0,
        inserts: parseInt(statusMap.Com_insert) || 0,
        updates: parseInt(statusMap.Com_update) || 0,
        deletes: parseInt(statusMap.Com_delete) || 0,
        filas_leidas: parseInt(statusMap.Innodb_rows_read) || 0,
        filas_insertadas: parseInt(statusMap.Innodb_rows_inserted) || 0,
        filas_actualizadas: parseInt(statusMap.Innodb_rows_updated) || 0,
        filas_eliminadas: parseInt(statusMap.Innodb_rows_deleted) || 0,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error("Error al obtener estado de BD", { context: CTX, error: error.message });
    res.status(500).json({
      conexion: { estado: "error", mensaje: "Error interno del servidor" },
      timestamp: new Date().toISOString(),
    });
  }
});

// ==========================================
// 🗄️ RUTA 2: TAMAÑO DE TABLAS
// ==========================================
router.get("/tablas", async (req, res) => {
  try {
    logger.info("Consultando tamaño de tablas", { context: CTX, user: req.user?.id });

    const dbName = process.env.DB_NAME;

    const [tablas] = await pool.query(
      `SELECT 
        TABLE_NAME AS tabla,
        TABLE_ROWS AS filas_estimadas,
        ROUND((DATA_LENGTH / 1024 / 1024), 3) AS datos_mb,
        ROUND((INDEX_LENGTH / 1024 / 1024), 3) AS indices_mb,
        ROUND(((DATA_LENGTH + INDEX_LENGTH) / 1024 / 1024), 3) AS total_mb,
        ENGINE AS motor,
        TABLE_COLLATION AS colacion,
        CREATE_TIME AS fecha_creacion,
        UPDATE_TIME AS ultima_actualizacion
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ?
      ORDER BY (DATA_LENGTH + INDEX_LENGTH) DESC`,
      [dbName]
    );

    const [totales] = await pool.query(
      `SELECT 
        COUNT(*) AS total_tablas,
        SUM(TABLE_ROWS) AS total_filas_estimadas,
        ROUND(SUM(DATA_LENGTH) / 1024 / 1024, 3) AS total_datos_mb,
        ROUND(SUM(INDEX_LENGTH) / 1024 / 1024, 3) AS total_indices_mb,
        ROUND(SUM(DATA_LENGTH + INDEX_LENGTH) / 1024 / 1024, 3) AS total_mb
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ?`,
      [dbName]
    );

    res.json({
      tablas,
      resumen: totales[0],
      base_de_datos: dbName,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error("Error al obtener tamaño de tablas", { context: CTX, error: error.message });
    res.status(500).json({ error: "Error al obtener tablas" });
  }
});

// ==========================================
// ⚡ RUTA 3: PROCESOS ACTIVOS
// ==========================================

// Helper interno — debe estar ANTES del router.get
const ofuscarTexto = (texto) => {
  if (!texto) return "—";
  const t = String(texto);
  if (t.length <= 2) return "••";
  return t[0] + "•".repeat(t.length - 2) + t[t.length - 1];
};

const filtrarQuery = (query) => {
  if (!query) return null;
  const upper = query.toUpperCase();
  const sensibles = [
    "SHOW FULL PROCESSLIST",
    "SHOW GLOBAL",
    "INFORMATION_SCHEMA",
    "PASSWORD",
    "GRANT",
    "CREATE USER",
    "ALTER USER",
  ];
  if (sensibles.some((s) => upper.includes(s))) return "[query interna]";
  return query;
};

router.get("/procesos", async (req, res) => {
  try {
    logger.info("Consultando procesos activos", { context: CTX, user: req.user?.id });

    const [procesos] = await pool.query("SHOW FULL PROCESSLIST");

    const procesosFormateados = procesos.map((p) => ({
      id: p.Id,
      usuario: ofuscarTexto(p.User),
      host: p.Host
        ? (String(p.Host).toLowerCase().includes("localhost") ? "localhost" : "•••.•••.•••")
        : "—",
      base_datos: p.db ? ofuscarTexto(p.db) : "—",
      comando: p.Command,
      tiempo_segundos: p.Time,
      estado: p.State || "—",
      info: p.Info ? filtrarQuery(p.Info.substring(0, 100)) : null,
    }));

    res.json({
      procesos: procesosFormateados,
      total: procesosFormateados.length,
      timestamp: new Date().toISOString(),
    });

  } catch (error) {
    logger.error("Error al obtener procesos", { context: CTX, error: error.message });
    res.status(500).json({ error: "Error al obtener procesos" });
  }
});


// ==========================================
// 📈 RUTA 4: MÉTRICAS DE NEGOCIO
// ==========================================
router.get("/metricas-negocio", async (req, res) => {
  try {
    logger.info("Consultando métricas de negocio", { context: CTX, user: req.user?.id });

    const queries = await Promise.allSettled([
      pool.query("SELECT COUNT(*) as total FROM productos WHERE estado = 'activo'"),
      pool.query("SELECT COUNT(*) as total FROM productos WHERE estado = 'inactivo'"),
      pool.query("SELECT COUNT(*) as total FROM users"),
      pool.query("SELECT COUNT(*) as total FROM ventas"),
      pool.query("SELECT COUNT(*) as total FROM ventas WHERE DATE(fecha_venta) = CURDATE()"),
      pool.query("SELECT COALESCE(SUM(total), 0) as total FROM ventas WHERE DATE(fecha_venta) = CURDATE()"),
      pool.query("SELECT COALESCE(SUM(total), 0) as total FROM ventas WHERE MONTH(fecha_venta) = MONTH(CURDATE()) AND YEAR(fecha_venta) = YEAR(CURDATE())"),
      pool.query("SELECT COUNT(*) as total FROM productos WHERE cantidad = 0 AND estado = 'activo'"),
    ]);

    const safeVal = (result, key = "total") => {
      if (result.status === "fulfilled") {
        return result.value[0]?.[0]?.[key] ?? 0;
      }
      return 0;
    };

    res.json({
      productos: {
        activos: safeVal(queries[0]),
        inactivos: safeVal(queries[1]),
        sin_stock: safeVal(queries[7]),
      },
      usuarios: {
        total_registrados: safeVal(queries[2]),
      },
      ventas: {
        total_historico: safeVal(queries[3]),
        hoy_cantidad: safeVal(queries[4]),
        hoy_monto: parseFloat(safeVal(queries[5], "total")) || 0,
        mes_actual_monto: parseFloat(safeVal(queries[6], "total")) || 0,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    logger.error("Error al obtener métricas de negocio", { context: CTX, error: error.message });
    res.status(500).json({ error: "Error al obtener métricas" });
  }
});

export default router;