const express = require("express");
const crypto = require("node:crypto");
const path = require("node:path");
const { Pool } = require("pg");

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && !/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL)
    ? { rejectUnauthorized: false } : false
});

function authorized(req, res, next) {
  const expected = process.env.ADMIN_TOKEN || "";
  const supplied = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!expected || !supplied) return res.status(401).json({ error: "Unauthorized" });
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

const admin = [authorized];
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const dateOnly = value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
const validRange = (start, end) => dateOnly(start) && dateOnly(end) && start < end;

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS properties (
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      nightly_price NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (nightly_price >= 0),
      capacity INTEGER NOT NULL DEFAULT 2 CHECK (capacity > 0),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS bookings (
      id BIGSERIAL PRIMARY KEY,
      property_id BIGINT NOT NULL REFERENCES properties(id),
      guest_name TEXT NOT NULL,
      guest_phone TEXT NOT NULL,
      check_in DATE NOT NULL,
      check_out DATE NOT NULL,
      guests INTEGER NOT NULL DEFAULT 1 CHECK (guests > 0),
      total_price NUMERIC(12,2) NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','cancelled','completed')),
      notes TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (check_out > check_in)
    );
    CREATE INDEX IF NOT EXISTS bookings_property_dates_idx ON bookings(property_id, check_in, check_out);
    CREATE TABLE IF NOT EXISTS tasks (
      id BIGSERIAL PRIMARY KEY,
      property_id BIGINT REFERENCES properties(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      due_date DATE,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

app.get("/health", asyncRoute(async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ ok: true, service: "ai-rental-manager" });
}));

app.get("/api/public/properties", asyncRoute(async (_req, res) => {
  const { rows } = await pool.query(
    "SELECT id, name, address, description, nightly_price, capacity FROM properties WHERE status='active' ORDER BY id DESC"
  );
  res.json(rows);
}));

app.get("/api/summary", ...admin, asyncRoute(async (_req, res) => {
  const [properties, bookings, tasks, revenue] = await Promise.all([
    pool.query("SELECT COUNT(*)::int AS count FROM properties WHERE status='active'"),
    pool.query("SELECT COUNT(*)::int AS count FROM bookings WHERE status IN ('pending','confirmed')"),
    pool.query("SELECT COUNT(*)::int AS count FROM tasks WHERE status <> 'done'"),
    pool.query("SELECT COALESCE(SUM(total_price),0)::numeric(12,2) AS total FROM bookings WHERE status IN ('confirmed','completed')")
  ]);
  res.json({
    properties: properties.rows[0].count,
    bookings: bookings.rows[0].count,
    tasks: tasks.rows[0].count,
    revenue: revenue.rows[0].total
  });
}));

app.get("/api/properties", ...admin, asyncRoute(async (_req, res) => {
  const { rows } = await pool.query("SELECT * FROM properties ORDER BY id DESC");
  res.json(rows);
}));

app.post("/api/properties", ...admin, asyncRoute(async (req, res) => {
  const { name, address = "", description = "", nightly_price = 0, capacity = 2 } = req.body;
  if (!String(name || "").trim()) return res.status(400).json({ error: "Укажите название объекта" });
  const price = Number(nightly_price);
  const people = Number(capacity);
  if (!Number.isFinite(price) || price < 0 || !Number.isInteger(people) || people < 1) {
    return res.status(400).json({ error: "Проверьте цену и вместимость" });
  }
  const { rows } = await pool.query(
    "INSERT INTO properties(name,address,description,nightly_price,capacity) VALUES($1,$2,$3,$4,$5) RETURNING *",
    [String(name).trim(), address, description, price, people]
  );
  res.status(201).json(rows[0]);
}));

app.patch("/api/properties/:id", ...admin, asyncRoute(async (req, res) => {
  const { name, address, description, nightly_price, capacity, status } = req.body;
  const { rows } = await pool.query(
    `UPDATE properties SET
      name=COALESCE($1,name), address=COALESCE($2,address), description=COALESCE($3,description),
      nightly_price=COALESCE($4,nightly_price), capacity=COALESCE($5,capacity), status=COALESCE($6,status)
     WHERE id=$7 RETURNING *`,
    [name, address, description, nightly_price, capacity, status, req.params.id]
  );
  if (!rows[0]) return res.status(404).json({ error: "Объект не найден" });
  res.json(rows[0]);
}));

app.get("/api/bookings", ...admin, asyncRoute(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT b.*, p.name AS property_name FROM bookings b
     JOIN properties p ON p.id=b.property_id ORDER BY b.check_in DESC, b.id DESC`
  );
  res.json(rows);
}));

app.post("/api/bookings", ...admin, asyncRoute(async (req, res) => {
  const { property_id, guest_name, guest_phone, check_in, check_out, guests = 1, notes = "" } = req.body;
  if (!property_id || !String(guest_name || "").trim() || !String(guest_phone || "").trim() || !validRange(check_in, check_out)) {
    return res.status(400).json({ error: "Заполните гостя, телефон и корректные даты" });
  }
  const count = Number(guests);
  if (!Number.isInteger(count) || count < 1) return res.status(400).json({ error: "Некорректное число гостей" });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [property_id]);
    const property = await client.query("SELECT * FROM properties WHERE id=$1 AND status='active' FOR UPDATE", [property_id]);
    if (!property.rows[0]) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Объект не найден или неактивен" });
    }
    if (count > property.rows[0].capacity) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Превышена вместимость объекта" });
    }
    const conflict = await client.query(
      `SELECT id FROM bookings WHERE property_id=$1 AND status IN ('pending','confirmed')
       AND check_in < $3::date AND check_out > $2::date LIMIT 1`,
      [property_id, check_in, check_out]
    );
    if (conflict.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "На эти даты объект уже занят" });
    }
    const nights = Math.round((Date.parse(check_out) - Date.parse(check_in)) / 86400000);
    const total = Number(property.rows[0].nightly_price) * nights;
    const inserted = await client.query(
      `INSERT INTO bookings(property_id,guest_name,guest_phone,check_in,check_out,guests,total_price,notes)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [property_id, String(guest_name).trim(), String(guest_phone).trim(), check_in, check_out, count, total, notes]
    );
    await client.query("COMMIT");
    res.status(201).json(inserted.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}));

app.patch("/api/bookings/:id/status", ...admin, asyncRoute(async (req, res) => {
  const allowed = ["pending", "confirmed", "cancelled", "completed"];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ error: "Недопустимый статус" });
  const { rows } = await pool.query("UPDATE bookings SET status=$1 WHERE id=$2 RETURNING *", [req.body.status, req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: "Бронирование не найдено" });
  res.json(rows[0]);
}));

app.get("/api/tasks", ...admin, asyncRoute(async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT t.*, p.name AS property_name FROM tasks t LEFT JOIN properties p ON p.id=t.property_id
     ORDER BY (t.status='done'), t.due_date NULLS LAST, t.id DESC`
  );
  res.json(rows);
}));

app.post("/api/tasks", ...admin, asyncRoute(async (req, res) => {
  const { title, details = "", property_id = null, due_date = null } = req.body;
  if (!String(title || "").trim()) return res.status(400).json({ error: "Укажите название задачи" });
  const { rows } = await pool.query(
    "INSERT INTO tasks(title,details,property_id,due_date) VALUES($1,$2,$3,$4) RETURNING *",
    [String(title).trim(), details, property_id || null, due_date || null]
  );
  res.status(201).json(rows[0]);
}));

app.patch("/api/tasks/:id", ...admin, asyncRoute(async (req, res) => {
  const allowed = ["open", "in_progress", "done"];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ error: "Недопустимый статус" });
  const { rows } = await pool.query("UPDATE tasks SET status=$1 WHERE id=$2 RETURNING *", [req.body.status, req.params.id]);
  if (!rows[0]) return res.status(404).json({ error: "Задача не найдена" });
  res.json(rows[0]);
}));

app.post("/api/assistant", ...admin, (_req, res) => {
  res.status(501).json({
    error: "AI assistant is not configured yet",
    message: "Подключение модели и безопасных инструментов будет следующим этапом."
  });
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: "Внутренняя ошибка сервера" });
});

const port = Number(process.env.PORT || 3000);
initDb().then(() => app.listen(port, () => console.log(`Rental Manager listening on ${port}`)))
  .catch(error => { console.error("Database initialization failed", error); process.exit(1); });
