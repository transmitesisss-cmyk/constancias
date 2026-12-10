import { auth, db, googleProvider } from "./firebase.js";
import { signInWithPopup, signOut, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc,
  query, where, orderBy, limit, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";

const $ = id => document.getElementById(id);
let currentUser = null, currentCentre = null, isAdmin = false, foundPerson = null, pendingDuplicate = null;
const today = () => {
  const d = new Date(), off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000).toISOString().slice(0, 10);
};
const norm = s => (s || "").toString().trim().toLowerCase().replace(/\s+/g, "");
const idKey = s => norm(s).replace(/[^a-z0-9]/g, "");
const msg = (id, text, type = "") => { const e = $(id); if (e) { e.textContent = text; e.className = `message ${type}`; } };
const toast = text => { const e = $("toast"); if (e) { e.textContent = text; e.classList.remove("hidden"); setTimeout(() => e.classList.add("hidden"), 3200); } };
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const centreId = () => currentCentre?.centroId || currentCentre?.id;

async function login() {
  msg("loginMessage", "Abriendo Google...");
  try { await signInWithPopup(auth, googleProvider); }
  catch (e) { console.error("[LOGIN]", e); msg("loginMessage", `${e.code || "Error"}: ${e.message}`, "error"); }
}
$("googleLogin").addEventListener("click", login);
$("logoutBtn").addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, async user => {
  if (!user) {
    currentUser = null; currentCentre = null; isAdmin = false;
    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
    return;
  }

  currentUser = user;
  let etapa = "Preparando sesión";

  try {
    etapa = "Consultando centro";
    if (!user.email) throw new Error("La cuenta de Google no tiene correo electrónico.");
    const email = user.email.trim().toLowerCase();
    console.info("[INICIO] Consultando centro:", email);

    const centreSnap = await getDoc(doc(db, "centros", email));
    if (!centreSnap.exists() || centreSnap.data().activo !== true) {
      console.warn("[INICIO] Centro inexistente o inactivo:", email);
      await signOut(auth);
      msg("loginMessage", "Este correo no está autorizado como centro. Revisa el documento en Firestore > centros.", "error");
      return;
    }

    currentCentre = { id: centreSnap.id, ...centreSnap.data() };
    console.info("[INICIO] Centro validado:", currentCentre);
    console.info("[INICIO] Código de centro para consultas:", centreId());

    etapa = "Consultando permisos de usuario";
    const roleSnap = await getDoc(doc(db, "usuarios", user.uid));
    const userRoleAdmin = roleSnap.exists()
      && roleSnap.data().rol === "admin"
      && roleSnap.data().activo === true;
    // Para el centro HMQ actual, también se reconoce el rol admin guardado
    // directamente en centros/{correo}. Esto evita exigir un segundo documento
    // usuarios/{uid} para la cuenta institucional ya autorizada.
    const centreRoleAdmin = String(currentCentre.rol || "").trim().toLowerCase() === "admin";
    isAdmin = userRoleAdmin || centreRoleAdmin;
    console.info("[INICIO] Perfil:", {
      uid: user.uid, email, existeDocumentoUsuario: roleSnap.exists(),
      rolCentro: currentCentre.rol || null, adminPorUsuario: userRoleAdmin, adminPorCentro: centreRoleAdmin, esAdmin: isAdmin
    });

    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");
    $("centreLabel").textContent = currentCentre.nombre || currentCentre.centroId || currentCentre.id;
    $("userName").textContent = user.displayName || "Usuario";
    $("userEmail").textContent = user.email || "";
    $("userInitial").textContent = (user.displayName || user.email || "U").charAt(0).toUpperCase();
    $("adminBadge").textContent = isAdmin ? "Administrador autorizado" : "Gestión colaborativa";
    $("adminBadge").className = `pill ${isAdmin ? "blue" : "amber"}`;
    $("view-admin").querySelector(".notice").textContent = isAdmin
      ? "Puedes administrar los catálogos. Los usuarios normales también pueden agregar motivos y personal; solo administración puede desactivarlos."
      : "Puedes agregar motivos y personal para este centro. La desactivación de registros está reservada a administración.";
    // El apartado está disponible para todos: cualquier usuario puede agregar
    // motivos y responsables de entrega, tal como se solicitó.
    $("mainNav").querySelector('[data-view="admin"]').classList.remove("hidden");
    $("issueDate").value = today();
    suggestExit();

    etapa = "Cargando motivos";
    try {
      await loadMotives();
      console.info("[INICIO] Motivos cargados.");
    } catch (e) {
      console.error("[INICIO] ERROR CARGANDO MOTIVOS:", { codigo: e.code, mensaje: e.message, error: e });
      msg("saveMessage", `No se pudieron cargar los motivos: ${e.code || ""} ${e.message}`, "error");
      toast("Error cargando motivos. Revisa la consola.");
    }

    etapa = "Cargando personal";
    try {
      await loadStaff();
      console.info("[INICIO] Personal cargado.");
    } catch (e) {
      console.error("[INICIO] ERROR CARGANDO PERSONAL:", { codigo: e.code, mensaje: e.message, error: e });
      toast("Error cargando personal. Revisa la consola.");
    }

    console.info("[INICIO] Acceso completado.");
  } catch (e) {
    console.error("[INICIO] ERROR:", {
      etapa, codigo: e.code || "", mensaje: e.message || String(e),
      email: user.email || "", uid: user.uid || "", error: e
    });
    await signOut(auth);
    msg("loginMessage", `Error en "${etapa}": ${e.code || "sin código"} - ${e.message || e}`, "error");
  }
});

$("mainNav").addEventListener("click", e => {
  const b = e.target.closest("[data-view]"); if (!b) return;
  document.querySelectorAll(".nav-item").forEach(x => x.classList.toggle("active", x === b));
  document.querySelectorAll(".view").forEach(x => x.classList.add("hidden"));
  $("view-" + b.dataset.view).classList.remove("hidden");
  $("pageTitle").textContent = ({registro:"Nueva constancia",historial:"Historial",personas:"Base de personas",admin:"Administración"})[b.dataset.view];
});

function suggestExit() {
  const d = new Date(Date.now() + 10 * 60000);
  $("exitTime").value = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
$("suggestExit").addEventListener("click", suggestExit);
$("entryTime").value = "";

async function loadMotives() {
  // Ordenamos en el navegador para evitar índices compuestos innecesarios.
  const qy = query(collection(db, "motivos"), where("activo", "==", true));
  const snap = await getDocs(qy);
  const sel = $("reasonSelect"); sel.innerHTML = '<option value="">Seleccionar motivo...</option>';
  const docs = snap.docs.slice().sort((a,b) => (a.data().nombre || "").localeCompare(b.data().nombre || "", "es"));
  docs.forEach(d => { const o = document.createElement("option"); o.value = d.id; o.textContent = d.data().nombre; sel.appendChild(o); });
  const list = $("reasonList"); list.innerHTML = "";
  docs.forEach(d => list.appendChild(managedRow(d.data().nombre, async () => {
    if (!isAdmin) return toast("Solo administración puede desactivar motivos.");
    await updateDoc(doc(db, "motivos", d.id), {activo:false, desactivadoPor:currentUser.uid, desactivadoEn:serverTimestamp()});
    await loadMotives();
  }, isAdmin)));
}
async function loadStaff() {
  // Consultar solo por centro evita exigir un índice compuesto. El filtro de
  // activos se aplica localmente; las reglas de Firestore siguen limitando
  // la lectura a documentos del centro autenticado.
  const qy = query(collection(db, "personal"), where("centroId", "==", centreId()));
  const snap = await getDocs(qy);
  const sel = $("staffSelect"); sel.innerHTML = '<option value="">Seleccionar personal...</option>';
  const list = $("staffList"); list.innerHTML = "";
  const docs = snap.docs.filter(d => d.data().activo === true).slice().sort((a,b) => (a.data().nombre || "").localeCompare(b.data().nombre || "", "es"));
  docs.forEach(d => {
    const o = document.createElement("option"); o.value = d.id; o.textContent = d.data().nombre; sel.appendChild(o);
    list.appendChild(managedRow(d.data().nombre, async () => {
      if (!isAdmin) return toast("Solo administración puede desactivar personal.");
      await updateDoc(doc(db, "personal", d.id), {activo:false, desactivadoPor:currentUser.uid, desactivadoEn:serverTimestamp()});
      await loadStaff();
    }, isAdmin));
  });
}
function managedRow(name, remove, canRemove = false) {
  const div = document.createElement("div"); div.className = "managed-item";
  const span = document.createElement("span"); span.textContent = name;
  div.append(span);
  if (canRemove) {
    const btn = document.createElement("button"); btn.textContent = "Desactivar"; btn.onclick = remove;
    div.append(btn);
  }
  return div;
}
$("addReason").addEventListener("click", async () => {
  try {
    const nombre = $("newReason").value.trim(); if (!nombre) return;
    await addDoc(collection(db, "motivos"), {
      nombre, activo:true, creadoPor:currentUser.uid, creadoPorCorreo:currentUser.email || "",
      centroOrigen:centreId(), creadoEn:serverTimestamp()
    });
    $("newReason").value = ""; await loadMotives(); toast("Motivo agregado.");
  } catch (e) { console.error("[ADMIN] Agregar motivo:", e); toast(`No se pudo agregar: ${e.code || ""} ${e.message}`); }
});
$("addStaff").addEventListener("click", async () => {
  try {
    const nombre = $("newStaff").value.trim(); if (!nombre) return;
    await addDoc(collection(db, "personal"), {
      nombre, centroId:centreId(), activo:true, creadoPor:currentUser.uid,
      creadoPorCorreo:currentUser.email || "", creadoEn:serverTimestamp()
    });
    $("newStaff").value = ""; await loadStaff(); toast("Personal agregado.");
  } catch (e) { console.error("[ADMIN] Agregar personal:", e); toast(`No se pudo agregar: ${e.code || ""} ${e.message}`); }
});

$("searchPerson").addEventListener("click", searchPerson);
$("personId").addEventListener("keydown", e => { if (e.key === "Enter") searchPerson(); });
async function searchPerson() {
  const raw = $("personId").value.trim(); if (!raw) return msg("personStatus", "Ingresa DUI o afiliación.", "error");
  try {
    const snap = await getDoc(doc(db, "personas", idKey(raw)));
    if (snap.exists()) {
      foundPerson = {id:snap.id, ...snap.data()};
      $("personName").value = foundPerson.nombre || "";
      $("personCompany").value = foundPerson.empresa || "";
      $("personType").value = foundPerson.tipoPersona || "";
      $("personPhone").value = foundPerson.telefono || "";
      msg("personStatus", "Persona encontrada. Puedes actualizar los datos al guardar.", "success");
    } else {
      foundPerson = null;
      $("personName").value = ""; $("personCompany").value = ""; $("personType").value = ""; $("personPhone").value = "";
      msg("personStatus", "No existe. Completa los datos para agregarla a la base compartida.", "success");
    }
  } catch (e) { console.error("[PERSONAS] Buscar:", e); msg("personStatus", `Error al buscar (${e.code || ""}): ${e.message}`, "error"); }
}

function readForm() {
  const v = {
    duiAfiliacion:$("personId").value.trim(), nombre:$("personName").value.trim(),
    empresa:$("personCompany").value.trim(), tipoPersona:$("personType").value,
    telefono:$("personPhone").value.trim(), fecha:$("issueDate").value,
    horaEntrada:$("entryTime").value, horaSalida:$("exitTime").value,
    motivoId:$("reasonSelect").value, motivo:$("reasonSelect").selectedOptions[0]?.textContent || "",
    quienEntregoId:$("staffSelect").value, quienEntrego:$("staffSelect").selectedOptions[0]?.textContent || "",
    observaciones:$("observations").value.trim()
  };
  const required = ["duiAfiliacion","nombre","empresa","tipoPersona","fecha","horaEntrada","horaSalida","motivoId","quienEntregoId"];
  if (required.some(k => !v[k])) throw new Error("Completa todos los campos obligatorios.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.fecha)) throw new Error("Fecha inválida.");
  return v;
}
$("saveConstancia").addEventListener("click", async () => {
  try {
    if (!currentUser || !currentCentre) throw new Error("Sesión o centro no identificado.");
    const v = readForm(), pkey = idKey(v.duiAfiliacion);
    if (!pkey) throw new Error("DUI o afiliación inválido.");
    await setDoc(doc(db, "personas", pkey), {
      duiAfiliacion:v.duiAfiliacion, nombre:v.nombre, empresa:v.empresa, tipoPersona:v.tipoPersona,
      telefono:v.telefono, activo:true, actualizadoEn:serverTimestamp(),
      ...(foundPerson ? {} : {creadoEn:serverTimestamp(), creadoPor:currentUser.uid})
    }, {merge:true});
    const duplicateQ = query(collection(db, "constancias"),
      where("centroId","==",centreId()), where("personaKey","==",pkey),
      where("fecha","==",v.fecha), orderBy("creadoEn","desc"));
    const duplicates = await getDocs(duplicateQ);
    if (!pendingDuplicate && !duplicates.empty) {
      pendingDuplicate = {v, pkey, personId:pkey, duplicates:duplicates.docs.map(d => ({id:d.id,...d.data()}))};
      showDuplicate(pendingDuplicate); return;
    }
    await writeConstancia(v, pkey);
  } catch (e) { console.error("[CONSTANCIAS] Guardar:", e); msg("saveMessage", e.message, "error"); }
});
function showDuplicate(data) {
  $("duplicateList").innerHTML = data.duplicates.map(d => `
    <div class="duplicate-record"><b>${esc(d.motivo)}</b><br>
    Fecha: ${esc(d.fecha)} · Entrada: ${esc(d.horaEntrada)} · Salida: ${esc(d.horaSalida)}<br>
    Entregó: ${esc(d.quienEntrego)}<br>
    Observaciones: ${esc(d.observaciones || "Sin observaciones registradas")}</div>`).join("");
  $("duplicateModal").classList.remove("hidden");
}
$("cancelDuplicate").addEventListener("click", () => {$("duplicateModal").classList.add("hidden"); pendingDuplicate = null;});
$("continueDuplicate").addEventListener("click", async () => {
  if (!pendingDuplicate) return;
  const p = pendingDuplicate; pendingDuplicate = null; $("duplicateModal").classList.add("hidden");
  try { await writeConstancia(p.v, p.pkey); }
  catch (e) { console.error("[CONSTANCIAS] Continuar duplicado:", e); msg("saveMessage", e.message, "error"); }
});
async function writeConstancia(v, pkey) {
  await addDoc(collection(db, "constancias"), {
    ...v, personaKey:pkey, personaId:pkey, centroId:centreId(), centroNombre:currentCentre.nombre,
    correoCentro:currentUser.email, creadoPor:currentUser.uid, creadoEn:serverTimestamp(), estado:"emitida"
  });
  msg("saveMessage", "Constancia guardada correctamente.", "success");
  toast("Constancia registrada."); $("historyDate").value = v.fecha; clearForm(false);
}
function clearForm(clearMsg = true) {
  ["personId","personName","personCompany","personPhone","entryTime","observations"].forEach(id => $(id).value = "");
  $("personType").value = ""; $("reasonSelect").value = ""; $("staffSelect").value = "";
  $("issueDate").value = today(); suggestExit(); foundPerson = null;
  if (clearMsg) msg("saveMessage", "");
}
$("clearForm").addEventListener("click", () => clearForm());

$("loadHistory").addEventListener("click", loadHistory);
async function loadHistory() {
  try {
    const filters = [where("centroId","==",centreId())];
    if ($("historyDate").value) filters.push(where("fecha","==",$("historyDate").value));
    const qy = query(collection(db,"constancias"), ...filters, orderBy("creadoEn","desc"), limit(250));
    const snap = await getDocs(qy), term = norm($("historySearch").value);
    const rows = snap.docs.map(d => ({id:d.id,...d.data()}))
      .filter(d => !term || [d.nombre,d.duiAfiliacion,d.motivo].some(x => norm(x).includes(term)));
    $("historyRows").innerHTML = rows.length
      ? rows.map(d => `<tr><td>${esc(d.fecha)}</td><td>${esc(d.nombre)}</td><td>${esc(d.duiAfiliacion)}</td><td>${esc(d.motivo)}</td><td>${esc(d.horaEntrada)} – ${esc(d.horaSalida)}</td><td><button class="btn tiny secondary" data-print="${d.id}">Imprimir</button></td></tr>`).join("")
      : '<tr><td colspan="6" class="empty">No se encontraron registros.</td></tr>';
    $("historyRows").querySelectorAll("[data-print]").forEach(b => b.addEventListener("click", () => printRecord(rows.find(x => x.id === b.dataset.print))));
  } catch (e) { console.error("[HISTORIAL]", e); toast(`No se pudo cargar el historial: ${e.code || ""} ${e.message}`); }
}
function printRecord(d) {
  if (!d) return;
  const w = window.open("", "_blank", "width=800,height=900");
  if (!w) return toast("El navegador bloqueó la ventana de impresión.");
  w.document.write(`<html><head><title>Constancia ISSS</title><style>body{font:15px Arial;padding:45px;color:#172536}h1{text-align:center;color:#123d70}hr{margin:25px 0}p{line-height:1.8}.foot{margin-top:70px;text-align:center}</style></head><body>
  <h1>INSTITUTO SALVADOREÑO DEL SEGURO SOCIAL</h1><h2 style="text-align:center">CONSTANCIA</h2><hr>
  <p>Por medio de la presente se hace constar que <b>${esc(d.nombre)}</b>, DUI/Afiliación <b>${esc(d.duiAfiliacion)}</b>, empresa <b>${esc(d.empresa)}</b>, tipo de persona <b>${esc(d.tipoPersona)}</b>, se presentó por el siguiente motivo: <b>${esc(d.motivo)}</b>.</p>
  <p>Fecha: ${esc(d.fecha)}<br>Hora de entrada: ${esc(d.horaEntrada)}<br>Hora de salida: ${esc(d.horaSalida)}<br>Centro: ${esc(d.centroNombre)}<br>Entregó: ${esc(d.quienEntrego)}</p>
  <p>Observaciones: ${esc(d.observaciones || "Ninguna")}</p><div class="foot">____________________________<br>${esc(d.quienEntrego)}</div>
  <script>window.onload=()=>window.print()<\/script></body></html>`);
  w.document.close();
}
$("searchPeople").addEventListener("click", async () => {
  const term = norm($("peopleSearch").value); if (!term) return;
  try {
    const snap = await getDocs(query(collection(db,"personas"), orderBy("nombre"), limit(300)));
    const rows = snap.docs.map(d => ({id:d.id,...d.data()}))
      .filter(d => norm(d.nombre).includes(term) || norm(d.duiAfiliacion).includes(term));
    $("peopleRows").innerHTML = rows.length
      ? rows.map(d => `<tr><td>${esc(d.nombre)}</td><td>${esc(d.duiAfiliacion)}</td><td>${esc(d.empresa)}</td><td>${esc(d.tipoPersona)}</td><td>${esc(d.telefono || "—")}</td></tr>`).join("")
      : '<tr><td colspan="5" class="empty">Sin resultados.</td></tr>';
  } catch (e) { console.error("[PERSONAS] Consulta:", e); toast(`Error consultando personas: ${e.code || ""} ${e.message}`); }
});
