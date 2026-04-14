import express from "express";
import pool from "../config/db.js";

const router = express.Router();

// 📋 Obtener empleados
router.get("/", async (req, res) => {
  try {
    const [empleados] = await pool.query(
      "SELECT * FROM users WHERE role_id = 2"
    );
    res.json(empleados);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ➕ Crear empleado
router.post("/", async (req, res) => {
  try {
    const { first_name, last_name, email, username, password } = req.body;

    const [result] = await pool.query(
      `INSERT INTO users 
      (first_name, last_name, email, username, password, role_id) 
      VALUES (?, ?, ?, ?, ?, 2)`,
      [first_name, last_name, email, username, password]
    );

    res.json({ id: result.insertId });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ✏️ Actualizar empleado
router.put("/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const { first_name, last_name, email } = req.body;

    await pool.query(
      "UPDATE users SET first_name=?, last_name=?, email=? WHERE id=?",
      [first_name, last_name, email, id]
    );

    res.json({ message: "Empleado actualizado" });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ❌ Eliminar empleado
router.delete("/:id", async (req, res) => {
  try {
    const { id } = req.params;

    await pool.query("DELETE FROM users WHERE id = ?", [id]);

    res.json({ message: "Empleado eliminado" });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export default router;