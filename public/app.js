const $ = id => document.getElementById(id);
let token = sessionStorage.getItem("rental_admin_token") || "";
let properties = [];

function toast(message) {
  const node = $("toast"); node.textContent = message; node.classList.add("show");
  setTimeout(() => node.classList.remove("show"), 2600);
}
async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}), ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Ошибка запроса");
  return data;
}
function money(value) { return new Intl.NumberFormat("ru-RU", { style: "currency", currency: "RUB", maximumFractionDigits: 0 }).format(Number(value || 0)); }
function date(value) { return value ? new Date(value).toLocaleDateString("ru-RU") : "—"; }
function statusLabel(status) { return ({pending:"Ожидает",confirmed:"Подтверждено",cancelled:"Отменено",completed:"Завершено",open:"Открыта",in_progress:"В работе",done:"Выполнена"})[status] || status; }
function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }

async function refresh() {
  if (!token) { $("accessDialog").showModal(); return; }
  try {
    const [summary, props, bookings, tasks] = await Promise.all([
      api("/api/summary"), api("/api/properties"), api("/api/bookings"), api("/api/tasks")
    ]);
    properties = props;
    $("statProperties").textContent = summary.properties;
    $("statBookings").textContent = summary.bookings;
    $("statTasks").textContent = summary.tasks;
    $("statRevenue").textContent = money(summary.revenue);
    renderProperties(); renderBookings(bookings); renderTasks(tasks);
  } catch (error) {
    toast(error.message);
    if (error.message === "Unauthorized") { token = ""; sessionStorage.removeItem("rental_admin_token"); $("accessDialog").showModal(); }
  }
}
function renderProperties() {
  $("propertyGrid").innerHTML = properties.length ? properties.map(p => `
    <article class="property-card"><h3>${escapeHtml(p.name)}</h3><p>${escapeHtml(p.address || "Адрес не указан")}</p>
      <div class="property-meta"><span>${money(p.nightly_price)} / ночь</span><span>${p.capacity} гостей</span></div>
      <div class="property-meta" style="margin-top:12px"><span>${p.status === "active" ? "Активен" : "Неактивен"}</span><button class="row-action" data-edit-property="${p.id}">Изменить</button></div>
    </article>`).join("") : '<div class="empty">Пока нет объектов. Добавьте первый объект.</div>';
}
function renderBookings(rows) {
  $("bookingRows").innerHTML = rows.length ? rows.map(b => `
    <tr><td><b>${escapeHtml(b.guest_name)}</b><br><small>${escapeHtml(b.guest_phone)}</small></td>
    <td>${escapeHtml(b.property_name)}</td><td>${date(b.check_in)} — ${date(b.check_out)}</td>
    <td><b>${money(b.total_price)}</b></td><td><span class="pill ${b.status}">${statusLabel(b.status)}</span></td>
    <td><select aria-label="Статус" data-booking-status="${b.id}"><option value="">•••</option>${["pending","confirmed","cancelled","completed"].map(s => `<option value="${s}">${statusLabel(s)}</option>`).join("")}</select></td></tr>`).join("") : '<tr><td colspan="6" class="empty">Бронирований пока нет</td></tr>';
}
function renderTasks(rows) {
  $("taskList").innerHTML = rows.length ? rows.map(t => `
    <div class="task"><input type="checkbox" data-task-done="${t.id}" ${t.status === "done" ? "checked" : ""}>
      <div><b>${escapeHtml(t.title)}</b><small>${escapeHtml(t.property_name || "Без объекта")} · ${date(t.due_date)}</small></div>
    </div>`).join("") : '<div class="empty">Нет задач. Добавьте первую задачу.</div>';
}
function field(label, name, type = "text", value = "", required = false, extra = "") {
  return `<label>${label}<input name="${name}" type="${type}" value="${escapeHtml(value)}" ${required ? "required" : ""} ${extra}></label>`;
}
function selectField(label, name, options, value = "") {
  return `<label>${label}<select name="${name}" required>${options.map(o => `<option value="${o.value}" ${String(o.value)===String(value)?"selected":""}>${escapeHtml(o.label)}</option>`).join("")}</select></label>`;
}
function openForm(kind, item = null) {
  const form = $("entityForm"); form.dataset.kind = kind; form.dataset.id = item?.id || "";
  const title = {property:"Объект размещения",booking:"Бронирование",task:"Задача"};
  $("formTitle").textContent = item ? "Изменить: " + title[kind] : "Добавить: " + title[kind];
  let fields = "";
  if (kind === "property") fields =
    field("Название","name","text",item?.name || "",true) +
    field("Адрес","address","text",item?.address || "") +
    field("Цена за ночь, ₽","nightly_price","number",item?.nightly_price || 0,true,'min="0" step="1"') +
    field("Вместимость, гостей","capacity","number",item?.capacity || 2,true,'min="1" step="1"') +
    field("Описание","description","text",item?.description || "") +
    (item ? selectField("Статус","status",[{value:"active",label:"Активен"},{value:"inactive",label:"Неактивен"}],item.status) : "");
  if (kind === "booking") fields =
    selectField("Объект","property_id",properties.filter(p=>p.status==="active").map(p=>({value:p.id,label:p.name}))) +
    field("Имя гостя","guest_name","text","",true) + field("Телефон","guest_phone","tel","",true) +
    field("Заезд","check_in","date","",true) + field("Выезд","check_out","date","",true) +
    field("Количество гостей","guests","number",1,true,'min="1" step="1"') + field("Комментарий","notes");
  if (kind === "task") fields =
    field("Название задачи","title","text","",true) + field("Описание","details") +
    selectField("Объект (необязательно)","property_id",[{value:"",label:"Не выбран"},...properties.map(p=>({value:p.id,label:p.name}))]) +
    field("Срок","due_date","date");
  $("formFields").innerHTML = fields;
  $("entityDialog").showModal();
}

$("settingsBtn").onclick = () => { $("tokenInput").value = token; $("accessDialog").showModal(); };
$("saveTokenBtn").onclick = () => {
  const value = $("tokenInput").value.trim();
  if (value) { token = value; sessionStorage.setItem("rental_admin_token", token); setTimeout(refresh, 0); }
};
$("newPropertyBtn").onclick = () => openForm("property");
$("newBookingBtn").onclick = () => properties.length ? openForm("booking") : toast("Сначала добавьте объект");
$("newTaskBtn").onclick = () => openForm("task");
$("cancelEntity").onclick = () => $("entityDialog").close();
$("entityForm").onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget, data = Object.fromEntries(new FormData(form).entries()), kind = form.dataset.kind, id = form.dataset.id;
  for (const key of ["nightly_price","capacity","guests","property_id"]) if (data[key] !== undefined && data[key] !== "") data[key] = Number(data[key]);
  if (data.property_id === "") data.property_id = null;
  try {
    if (kind === "property" && id) await api("/api/properties/" + id, {method:"PATCH",body:JSON.stringify(data)});
    else await api("/api/" + (kind === "property" ? "properties" : kind === "booking" ? "bookings" : "tasks"), {method:"POST",body:JSON.stringify(data)});
    $("entityDialog").close(); toast("Сохранено"); refresh();
  } catch (error) { toast(error.message); }
};
document.addEventListener("click", event => {
  const button = event.target.closest("[data-edit-property]");
  if (button) openForm("property", properties.find(p => String(p.id) === button.dataset.editProperty));
});
document.addEventListener("change", async event => {
  const booking = event.target.closest("[data-booking-status]");
  const task = event.target.closest("[data-task-done]");
  try {
    if (booking && booking.value) await api("/api/bookings/" + booking.dataset.bookingStatus + "/status", {method:"PATCH",body:JSON.stringify({status:booking.value})});
    if (task) await api("/api/tasks/" + task.dataset.taskDone, {method:"PATCH",body:JSON.stringify({status:task.checked?"done":"open"})});
    if (booking || task) refresh();
  } catch (error) { toast(error.message); }
});
refresh();
