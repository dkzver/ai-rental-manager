const express = require("express");
const crypto = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const Database = require("better-sqlite3");

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const dataDir = process.env.DATA_DIR || path.join(__dirname, "data");
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, "rental.db"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");
db.pragma("busy_timeout = 5000");

function authorized(req, res, next) {
  const expected = process.env.ADMIN_TOKEN || "";
  const supplied = (req.headers.authorization || "").replace(/^Bearer\\s+/i, "");
  if (!expected || !supplied) return res.status(401).json({ error: "Unauthorized" });
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}
const admin = [authorized];
const route = fn => (req, res) => {
  try { fn(req, res); } catch (error) { console.error(error); res.status(500).json({ error: "Внутренняя ошибка сервера" }); }
};
const dateOnly = value => /^\\d{4}-\\d{2}-\\d{2}$/.test(String(value || ""));
const validRange = (start, end) => dateOnly(start) && dateOnly(end) && start < end;

db.exec(`
  CREATE TABLE IF NOT EXISTS properties (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    address TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    nightly_price REAL NOT NULL DEFAULT 0 CHECK (nightly_price >= 0),
    capacity INTEGER NOT NULL DEFAULT 2 CHECK (capacity > 0),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER NOT NULL REFERENCES properties(id),
    guest_name TEXT NOT NULL,
    guest_phone TEXT NOT NULL,
    check_in TEXT NOT NULL,
    check_out TEXT NOT NULL,
    guests INTEGER NOT NULL DEFAULT 1 CHECK (guests > 0),
    total_price REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','cancelled','completed')),
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK (check_out > check_in)
  );
  CREATE INDEX IF NOT EXISTS bookings_property_dates_idx ON bookings(property_id, check_in, check_out);
  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER REFERENCES properties(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    due_date TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','done')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const one = (sql, ...params) => db.prepare(sql).get(...params);
const all = (sql, ...params) => db.prepare(sql).all(...params);
const run = (sql, ...params) => db.prepare(sql).run(...params);

app.get("/health", route((_req, res) => {
  one("SELECT 1 AS ok");
  res.json({ ok: true, service: "ai-rental-manager", database: "sqlite" });
}));

app.get("/api/public/properties", route((_req, res) => {
  res.json(all("SELECT id, name, address, description, nightly_price, capacity FROM properties WHERE status='active' ORDER BY id DESC"));
}));

app.get("/api/summary", ...admin, route((_req, res) => {
  res.json({
    properties: one("SELECT COUNT(*) AS count FROM properties WHERE status='active'").count,
    bookings: one("SELECT COUNT(*) AS count FROM bookings WHERE status IN ('pending','confirmed')").count,
    tasks: one("SELECT COUNT(*) AS count FROM tasks WHERE status <> 'done'").count,
    revenue: one("SELECT COALESCE(SUM(total_price),0) AS total FROM bookings WHERE status IN ('confirmed','completed')").total
  });
}));

app.get("/api/properties", ...admin, route((_req, res) => res.json(all("SELECT * FROM properties ORDER BY id DESC"))));

app.post("/api/properties", ...admin, route((req, res) => {
  const { name, address = "", description = "", nightly_price = 0, capacity = 2 } = req.body;
  if (!String(name || "").trim()) return res.status(400).json({ error: "Укажите название объекта" });
  const price = Number(nightly_price), people = Number(capacity);
  if (!Number.isFinite(price) || price < 0 || !Number.isInteger(people) || people < 1) return res.status(400).json({ error: "Проверьте цену и вместимость" });
  const result = run("INSERT INTO properties(name,address,description,nightly_price,capacity) VALUES(?,?,?,?,?)", String(name).trim(), address, description, price, people);
  res.status(201).json(one("SELECT * FROM properties WHERE id=?", result.lastInsertRowid));
}));

app.patch("/api/properties/:id", ...admin, route((req, res) => {
  const current = one("SELECT * FROM properties WHERE id=?", req.params.id);
  if (!current) return res.status(404).json({ error: "Объект не найден" });
  const b = req.body;
  const next = {
    name: b.name ?? current.name, address: b.address ?? current.address, description: b.description ?? current.description,
    nightly_price: b.nightly_price ?? current.nightly_price, capacity: b.capacity ?? current.capacity, status: b.status ?? current.status
  };
  if (!String(next.name).trim() || !Number.isFinite(Number(next.nightly_price)) || Number(next.nightly_price) < 0 ||
      !Number.isInteger(Number(next.capacity)) || Number(next.capacity) < 1 || !["active","inactive"].includes(next.status)) {
    return res.status(400).json({ error: "Проверьте данные объекта" });
  }
  run("UPDATE properties SET name=?,address=?,description=?,nightly_price=?,capacity=?,status=? WHERE id=?",
    next.name, next.address, next.description, Number(next.nightly_price), Number(next.capacity), next.status, req.params.id);
  res.json(one("SELECT * FROM properties WHERE id=?", req.params.id));
}));

app.get("/api/bookings", ...admin, route((_req, res) => {
  res.json(all("SELECT b.*, p.name AS property_name FROM bookings b JOIN properties p ON p.id=b.property_id ORDER BY b.check_in DESC, b.id DESC"));
}));

app.post("/api/bookings", ...admin, route((req, res) => {
  const { property_id, guest_name, guest_phone, check_in, check_out, guests = 1, notes = "" } = req.body;
  if (!property_id || !String(guest_name || "").trim() || !String(guest_phone || "").trim() || !validRange(check_in, check_out)) {
    return res.status(400).json({ error: "Заполните гостя, телефон и корректные даты" });
  }
  const count = Number(guests);
  if (!Number.isInteger(count) || count < 1) return res.status(400).json({ error: "Некорректное число гостей" });

  // BEGIN IMMEDIATE serializes booking writes: concurrent requests cannot both reserve overlapping dates.
  const createBooking = db.transaction(() => {
    const property = one("SELECT * FROM properties WHERE id=? AND status='active'", property_id);
    if (!property) return { error: "Объект не найден или неактивен", status: 404 };
    if (count > property.capacity) return { error: "Превышена вместимость объекта", status: 400 };
    const conflict = one(`SELECT id FROM bookings WHERE property_id=? AND status IN ('pending','confirmed')
      AND check_in < ? AND check_out > ? LIMIT 1`, property_id, check_out, check_in);
    if (conflict) return { error: "На эти даты объект уже занят", status: 409 };
    const nights = (Date.parse(check_out) - Date.parse(check_in)) / 86400000;
    const total = Number(property.nightly_price) * nights;
    const result = run(`INSERT INTO bookings(property_id,guest_name,guest_phone,check_in,check_out,guests,total_price,notes)
      VALUES(?,?,?,?,?,?,?,?)`, property_id, String(guest_name).trim(), String(guest_phone).trim(), check_in, check_out, count, total, notes);
    return { booking: one("SELECT * FROM bookings WHERE id=?", result.lastInsertRowid) };
  });
  const result = createBooking.immediate();
  if (result.error) return res.status(result.status).json({ error: result.error });
  res.status(201).json(result.booking);
}));

app.patch("/api/bookings/:id/status", ...admin, route((req, res) => {
  const allowed = ["pending", "confirmed", "cancelled", "completed"];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ error: "Недопустимый статус" });
  const result = run("UPDATE bookings SET status=? WHERE id=?", req.body.status, req.params.id);
  if (!result.changes) return res.status(404).json({ error: "Бронирование не найдено" });
  res.json(one("SELECT * FROM bookings WHERE id=?", req.params.id));
}));

app.get("/api/tasks", ...admin, route((_req, res) => {
  res.json(all("SELECT t.*, p.name AS property_name FROM tasks t LEFT JOIN properties p ON p.id=t.property_id ORDER BY (t.status='done'), t.due_date, t.id DESC"));
}));

app.post("/api/tasks", ...admin, route((req, res) => {
  const { title, details = "", property_id = null, due_date = null } = req.body;
  if (!String(title || "").trim()) return res.status(400).json({ error: "Укажите название задачи" });
  const result = run("INSERT INTO tasks(title,details,property_id,due_date) VALUES(?,?,?,?)", String(title).trim(), details, property_id || null, due_date || null);
  res.status(201).json(one("SELECT * FROM tasks WHERE id=?", result.lastInsertRowid));
}));

app.patch("/api/tasks/:id", ...admin, route((req, res) => {
  const allowed = ["open", "in_progress", "done"];
  if (!allowed.includes(req.body.status)) return res.status(400).json({ error: "Недопустимый статус" });
  const result = run("UPDATE tasks SET status=? WHERE id=?", req.body.status, req.params.id);
  if (!result.changes) return res.status(404).json({ error: "Задача не найдена" });
  res.json(one("SELECT * FROM tasks WHERE id=?", req.params.id));
}));

app.post("/api/assistant", ...admin, (_req, res) => res.status(501).json({
  error: "AI assistant is not configured yet",
  message: "Подключение модели и безопасных инструментов будет следующим этапом."
}));

app.use((err, _req, res, _next) => { console.error(err); res.status(500).json({ error: "Внутренняя ошибка сервера" }); });
const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`Rental Manager listening on ${port}; SQLite: ${path.join(dataDir, "rental.db")}`));
