// RELEASE 20261210-10 — faster atomic save — companion patient details — stable queries, central people directory create/edit, import support.

import { auth, db, googleProvider } from "./firebase.js";

import {
  signInWithPopup,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";

import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  writeBatch,
  updateDoc,
  deleteDoc,
  query,
  where,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";

// ==========================================
// CONFIGURACIÓN GENERAL
// ==========================================

const $ = id => document.getElementById(id);

function finishAuthLoading() {
  if (window.authLoaderTimer) clearTimeout(window.authLoaderTimer);
  const loader = $("authLoading");
  if (loader) loader.classList.add("done");
}

let currentUser = null;
let currentCentre = null;
let isAdmin = false;
let foundPerson = null;
let pendingDuplicate = null;
let savingConstancia = false;
let constanciaQueueRunning = false;
let constanciaQueue = [];
let constanciaQueueStorageKey = "";


const today = () => {
  const d = new Date();
  const off = d.getTimezoneOffset();
  return new Date(d.getTime() - off * 60000)
    .toISOString().slice(0, 10);
};

const norm = s =>
  (s || "").toString().trim().toLowerCase().replace(/\s+/g, "");

const idKey = s =>
  norm(s).replace(/[^a-z0-9]/g, "");

const centreId = () => currentCentre?.centroId;

const msg = (id, text, type = "") => {
  const e = $(id);
  if (e) {
    e.textContent = text;
    e.className = `message ${type}`;
  }
};

const toast = text => {
  const e = $("toast");
  if (e) {
    e.textContent = text;
    e.classList.remove("hidden");
    setTimeout(() => e.classList.add("hidden"), 3200);
  }
};

const esc = s =>
  String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));

// ==========================================
// AUTENTICACIÓN
// ==========================================

async function login() {
  msg("loginMessage", "Abriendo Google...");

  try {
    await signInWithPopup(auth, googleProvider);
  } catch (e) {
    console.error("[LOGIN]", e);
    msg(
      "loginMessage",
      `${e.code || "Error"}: ${e.message}`,
      "error"
    );
  }
}

$("googleLogin").addEventListener("click", login);

$("logoutBtn").addEventListener("click", () => signOut(auth));

// ==========================================
// SESIÓN Y VALIDACIÓN DEL CENTRO
// ==========================================

onAuthStateChanged(auth, async user => {

  if (!user) {
    currentUser = null;
    currentCentre = null;
    isAdmin = false;

    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
    finishAuthLoading();

    return;
  }

  currentUser = user;

  let etapa = "Preparando sesión";

  try {

    etapa = "Consultando centro";

    if (!user.email) {
      throw new Error("La cuenta no tiene correo electrónico.");
    }

    const email = user.email.trim().toLowerCase();

    console.info("[INICIO] Consultando centro:", email);

    const centreSnap = await getDoc(
      doc(db, "centros", email)
    );

    if (!centreSnap.exists() ||
        centreSnap.data().activo !== true) {

      await signOut(auth);

      msg(
        "loginMessage",
        "Este correo no está autorizado como centro.",
        "error"
      );

      return;
    }

    currentCentre = {
      id: centreSnap.id,
      ...centreSnap.data()
    };

    constanciaQueueStorageKey = `isss_constancias_queue_${currentCentre.centroId || currentCentre.id}`;
    loadConstanciaQueue();
    renderConstanciaQueue();

    console.info("[INICIO] Centro validado:", currentCentre);

    // ======================================
    // CORRECCIÓN PRINCIPAL DEL ADMINISTRADOR
    // ======================================

    etapa = "Consultando permisos";

    const roleSnap = await getDoc(
      doc(db, "usuarios", user.uid)
    );

    const adminCentro =
      currentCentre.rol === "admin";

    const adminUsuario =
      roleSnap.exists() &&
      roleSnap.data().rol === "admin" &&
      roleSnap.data().activo === true;

    isAdmin = adminCentro || adminUsuario;

    console.info("[INICIO] Perfil:", {
      uid: user.uid,
      email,
      rolCentro: currentCentre.rol,
      existeDocumentoUsuario: roleSnap.exists(),
      esAdmin: isAdmin
    });

    // ======================================
    // MOSTRAR APLICACIÓN
    // ======================================

    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");

    $("centreLabel").textContent =
      currentCentre.nombre ||
      currentCentre.centroId ||
      currentCentre.id;

    $("userName").textContent =
      user.displayName || "Usuario";

    $("userEmail").textContent = user.email || "";

    $("userInitial").textContent =
      (user.displayName || user.email || "U")
      .charAt(0).toUpperCase();

    $("adminBadge").textContent = isAdmin
      ? "Administrador autorizado"
      : "Gestión de motivos y personal";

    $("adminBadge").className =
      `pill ${isAdmin ? "blue" : "amber"}`;

    // Los usuarios normales también pueden acceder
    // a la gestión de motivos y personal.
    $("view-admin").querySelector(".notice")
      .classList.add("hidden");

    $("mainNav")
      .querySelector('[data-view="admin"]')
      .classList.remove("hidden");

    $("issueDate").value = today();

    suggestExit();

    // ======================================
    // CARGAR MOTIVOS
    // ======================================

    etapa = "Cargando motivos";

    try {
      await loadMotives();
      console.info("[INICIO] Motivos cargados.");
    } catch (e) {
      console.error("[INICIO] ERROR CARGANDO MOTIVOS:", e);

      msg(
        "saveMessage",
        `Error cargando motivos: ${e.code || ""} ${e.message}`,
        "error"
      );
    }

    // ======================================
    // CARGAR PERSONAL
    // ======================================

    etapa = "Cargando personal";

    try {
      await loadStaff();
      console.info("[INICIO] Personal cargado.");
    } catch (e) {
      console.error("[INICIO] ERROR CARGANDO PERSONAL:", {
        code: e.code || "",
        message: e.message || String(e),
        centreId: centreId()
      });
      toast("Error cargando personal. Revisa la consola.");
    }

    console.info("[INICIO] Acceso completado.");\n    processConstanciaQueue();
    finishAuthLoading();

  } catch (e) {

    console.error("[INICIO] ERROR:", {
      etapa,
      codigo: e.code || "",
      mensaje: e.message || String(e),
      email: user.email,
      uid: user.uid
    });

    finishAuthLoading();
    msg(
      "loginMessage",
      `Error en "${etapa}": ${e.code || ""} - ${e.message}`,
      "error"
    );
    // No bloquear la interfaz esperando el cierre remoto de sesión.
    signOut(auth).catch(err => console.warn("[INICIO] No se pudo cerrar sesión automáticamente:", err));
  }
});

// ==========================================
// NAVEGACIÓN
// ==========================================

$("mainNav").addEventListener("click", e => {

  const b = e.target.closest("[data-view]");
  if (!b) return;

  if (b.dataset.view === "admin" && !currentCentre) {
    toast("No se ha identificado el centro.");
    return;
  }

  document.querySelectorAll(".nav-item")
    .forEach(x => x.classList.toggle("active", x === b));

  document.querySelectorAll(".view")
    .forEach(x => x.classList.add("hidden"));

  $("view-" + b.dataset.view).classList.remove("hidden");

  $("pageTitle").textContent = ({
    registro: "Nueva constancia",
    historial: "Historial",
    personas: "Base de personas",
    admin: "Gestión de motivos y personal"
  })[b.dataset.view];

});

// ==========================================
// HORARIOS — ENTRADA MANUAL CON AM/PM
// ==========================================

function normalizeTime12(value) {
  const raw = String(value || "").trim().toUpperCase();
  if (!raw) return "";
  const m12 = raw.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/);
  if (m12) {
    const h = Number(m12[1]), min = Number(m12[2]), ap = m12[3];
    if (h < 1 || h > 12 || min > 59) throw new Error("Hora inválida. Ejemplo: 08:30 AM.");
    return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")} ${ap}`;
  }
  const m24 = raw.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    const h24 = Number(m24[1]), min = Number(m24[2]);
    if (h24 > 23 || min > 59) throw new Error("Hora inválida. Ejemplo: 08:30 AM.");
    const ap = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 || 12;
    return `${String(h12).padStart(2, "0")}:${String(min).padStart(2, "0")} ${ap}`;
  }
  throw new Error("Escribe la hora como HH:MM y selecciona AM o PM.");
}

function readTimeControl(id) {
  const input = $(id);
  const period = $(`${id === "entryTime" ? "entry" : "exit"}Period`);
  if (!input || !period) return "";
  const raw = input.value.trim();
  if (!raw) return "";
  return normalizeTime12(`${raw} ${period.value}`);
}

function displayTime12(value) {
  if (!value) return "—";
  try { return normalizeTime12(value); }
  catch { return String(value); }
}

function updateTimeAmPm(id) {
  const input = $(id);
  const output = $(`${id}AmPm`);
  const period = $(`${id === "entryTime" ? "entry" : "exit"}Period`);
  if (!input || !output || !period) return;
  if (!input.value.trim()) {
    output.textContent = "Escribe la hora y selecciona AM o PM.";
    return;
  }
  try {
    output.textContent = normalizeTime12(`${input.value.trim()} ${period.value}`);
    output.classList.remove("time-invalid");
  } catch (error) {
    output.textContent = error.message;
    output.classList.add("time-invalid");
  }
}

function setTimeControl(id, date) {
  const hour24 = date.getHours();
  const hour12 = hour24 % 12 || 12;
  const periodId = id === "entryTime" ? "entryPeriod" : "exitPeriod";
  $(id).value = `${String(hour12).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  $(periodId).value = hour24 >= 12 ? "PM" : "AM";
  updateTimeAmPm(id);
}

function suggestExit() {
  setTimeControl("exitTime", new Date(Date.now() + 10 * 60000));
}

["entryTime", "exitTime"].forEach(id => {
  const input = $(id);
  const period = $(`${id === "entryTime" ? "entry" : "exit"}Period`);
  input.addEventListener("input", () => {
    const digits = input.value.replace(/\D/g, "").slice(0, 4);
    if (digits.length === 4) input.value = `${digits.slice(0, 2)}:${digits.slice(2)}`;
    updateTimeAmPm(id);
  });
  input.addEventListener("blur", () => {
    const digits = input.value.replace(/\D/g, "");
    if (digits.length === 3) input.value = `0${digits[0]}:${digits.slice(1)}`;
    else if (digits.length === 4) input.value = `${digits.slice(0, 2)}:${digits.slice(2)}`;
    updateTimeAmPm(id);
  });
  period.addEventListener("change", () => updateTimeAmPm(id));
  updateTimeAmPm(id);
});

$("suggestExit").addEventListener("click", suggestExit);
$("entryTime").value = "";
updateTimeAmPm("entryTime");

// ==========================================

async function loadMotives() {

  // Cada centro consulta únicamente sus propios motivos.
  const qy = query(
    collection(db, "motivos"),
    where("centroId", "==", centreId()),
    where("activo", "==", true)
  );

  const snap = await getDocs(qy);
  const motiveDocs = [...snap.docs].sort((a, b) =>
    String(a.data().nombre || "").localeCompare(
      String(b.data().nombre || ""), "es",
      { sensitivity: "base" }
    )
  );

  const container = $("reasonOptions");
  container.innerHTML = "";
  const searchInput = $("reasonSearch");
  const dropdown = $("reasonDropdown");
  const toggle = $("reasonToggle");
  const countLabel = $("reasonCount");
  const noResults = $("reasonNoResults");

  const updateReasonCount = () => {
    const count = document.querySelectorAll('input[name="reasonChoice"]:checked').length;
    if (countLabel) countLabel.textContent = count ? `${count} motivo${count === 1 ? "" : "s"} seleccionado${count === 1 ? "" : "s"}` : "Ningún motivo seleccionado";
  };

  if (toggle && !toggle.dataset.bound) {
    toggle.dataset.bound = "1";
    toggle.addEventListener("click", () => {
      const opening = dropdown.classList.contains("hidden");
      dropdown.classList.toggle("hidden", !opening);
      toggle.setAttribute("aria-expanded", String(opening));
      if (opening) searchInput?.focus();
    });
  }

  // Cerrar el desplegable al hacer clic fuera o pulsar Escape.
  if (!document.documentElement.dataset.reasonDismissBound) {
    document.documentElement.dataset.reasonDismissBound = "1";
    document.addEventListener("click", event => {
      const picker = document.querySelector(".reason-picker");
      const menu = $("reasonDropdown");
      const button = $("reasonToggle");
      if (picker && menu && button && !picker.contains(event.target)) {
        menu.classList.add("hidden");
        button.setAttribute("aria-expanded", "false");
      }
    });
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        $("reasonDropdown")?.classList.add("hidden");
        $("reasonToggle")?.setAttribute("aria-expanded", "false");
      }
    });
  }

  const filterReasonOptions = () => {
    const term = norm(searchInput?.value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    let visible = 0;
    container.querySelectorAll(".reason-check").forEach(label => {
      const labelText = norm(label.textContent).normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const show = !term || labelText.includes(term);
      // Clase específica: .reason-check tiene display:flex!important y no debe
      // ser ocultada por la clase genérica .hidden.
      label.classList.toggle("reason-filter-hidden", !show);
      if (show) visible++;
    });
    noResults?.classList.toggle("hidden", visible > 0);
  };

  if (searchInput && !searchInput.dataset.bound) {
    searchInput.dataset.bound = "1";
    ["input", "search", "keyup"].forEach(eventName =>
      searchInput.addEventListener(eventName, filterReasonOptions)
    );
  }

  const list = $("reasonList");
  if (list) list.innerHTML = "";

  if (!motiveDocs.length) {
    container.innerHTML = '<span class="optional">No hay motivos activos para este centro.</span>';
    return;
  }

  motiveDocs.forEach(d => {
    const data = d.data();

    // Casilla real: el valor y el nombre se guardan en la constancia.
    const label = document.createElement("label");
    label.className = "reason-check";

    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = "reasonChoice";
    input.value = d.id;
    input.dataset.nombre = data.nombre || "";

    const text = document.createElement("span");
    text.textContent = data.nombre || "Motivo sin nombre";

    label.append(input, text);
    input.addEventListener("change", updateReasonCount);
    container.appendChild(label);

    if (list) {
      list.appendChild(
        managedRow(data.nombre, async () => {
          await updateDoc(doc(db, "motivos", d.id), { activo: false });
          await loadMotives();
          toast("Motivo desactivado.");
        })
      );
    }
  });
  updateReasonCount();
  if (searchInput) searchInput.value = "";
  filterReasonOptions();
  if (noResults) noResults.classList.add("hidden");
}

// AGREGAR MOTIVO: DISPONIBLE PARA TODOS LOS CENTROS ACTIVOS

$("addReason").addEventListener("click", async () => {

  try {

    if (!currentUser || !currentCentre) {
      return toast("Debes iniciar sesión.");
    }

    const nombre = $("newReason").value.trim();

    if (!nombre) {
      return toast("Escribe el nombre del motivo.");
    }

    const nombreNormalizado = norm(nombre);

    const existente = await getDocs(
      query(
        collection(db, "motivos"),
        where("centroId", "==", centreId()),
        where("activo", "==", true)
      )
    );

    const repetido = existente.docs.some(
      d => norm(d.data().nombre) === nombreNormalizado
    );

    if (repetido) {
      return toast("Este motivo ya existe.");
    }

    await addDoc(collection(db, "motivos"), {

      nombre,
      activo: true,

      creadoPor: currentUser.uid,
      correoCreador: currentUser.email,

      centroId: centreId(),

      creadoEn: serverTimestamp()

    });

    $("newReason").value = "";

    await loadMotives();

    toast("Motivo agregado correctamente.");

  } catch (e) {

    console.error("[MOTIVOS] Error:", e);

    toast(
      `No se pudo agregar el motivo: ${e.code || ""} ${e.message}`
    );

  }

});

// ==========================================
// PERSONAL QUE ENTREGA
// ==========================================

async function loadStaff() {

  if (!centreId()) {
    throw new Error("El centro no tiene configurado el campo centroId.");
  }

  // La regla de Firestore exige limitar por centroId.
  // activo y nombre se filtran/ordenan en el navegador para evitar
  // índices compuestos.
  const qy = query(
    collection(db, "personal"),
    where("centroId", "==", centreId())
  );

  console.info("[PERSONAL] Consultando colección por centroId:", centreId());
  const snap = await getDocs(qy);
  console.info("[PERSONAL] Documentos recibidos:", snap.size);
  const staffDocs = snap.docs
    .filter(d => d.data().activo === true)
    .sort((a, b) =>
      String(a.data().nombre || "").localeCompare(
        String(b.data().nombre || ""), "es",
        { sensitivity: "base" }
      )
    );

  const sel = $("staffSelect");

  sel.innerHTML =
    '<option value="">Seleccionar personal...</option>';

  const list = $("staffList");
  list.innerHTML = "";

  staffDocs.forEach(d => {

    const data = d.data();

    const o = document.createElement("option");

    o.value = d.id;
    o.textContent = data.nombre;

    sel.appendChild(o);

    list.appendChild(
      managedRow(
        data.nombre,
        async () => {

          await updateDoc(
            doc(db, "personal", d.id),
            { activo: false }
          );

          await loadStaff();

          toast("Personal desactivado.");

        }
      )
    );

  });

}

// AGREGAR PERSONAL: DISPONIBLE PARA TODOS LOS CENTROS ACTIVOS

$("addStaff").addEventListener("click", async () => {

  try {

    if (!currentUser || !currentCentre) {
      return toast("Debes iniciar sesión.");
    }

    const nombre = $("newStaff").value.trim();

    if (!nombre) {
      return toast("Escribe el nombre del personal.");
    }

    if (!centreId()) throw new Error("El centro no tiene configurado centroId.");

    // La consulta solo usa centroId; la comprobación de activo y duplicado
    // se realiza localmente para no exigir índices compuestos.
    const qy = query(
      collection(db, "personal"),
      where("centroId", "==", centreId())
    );
    const existente = await getDocs(qy);
    const repetido = existente.docs.some(d =>
      d.data().activo === true && norm(d.data().nombre) === norm(nombre)
    );

    if (repetido) {
      return toast("Esta persona ya está registrada.");
    }

    await addDoc(collection(db, "personal"), {

      nombre,

      centroId: centreId(),

      activo: true,

      creadoPor: currentUser.uid,
      correoCreador: currentUser.email,

      creadoEn: serverTimestamp()

    });

    $("newStaff").value = "";

    await loadStaff();

    toast("Personal agregado correctamente.");

  } catch (e) {

    console.error("[PERSONAL] Error:", e);

    toast(
      `No se pudo agregar personal: ${e.code || ""} ${e.message}`
    );

  }

});

// ==========================================
// FILAS DE ADMINISTRACIÓN
// ==========================================

function managedRow(name, remove) {

  const div = document.createElement("div");
  div.className = "managed-item";

  const span = document.createElement("span");
  span.textContent = name;

  div.appendChild(span);

  // Solo administrador puede desactivar registros.
  if (isAdmin) {

    const btn = document.createElement("button");

    btn.textContent = "Desactivar";
    btn.className = "btn tiny secondary";

    btn.onclick = async () => {

      if (!confirm(`¿Deseas desactivar "${name}"?`)) {
        return;
      }

      try {
        await remove();
      } catch (e) {
        console.error("[GESTIÓN] Error:", e);
        toast(`No se pudo desactivar: ${e.message}`);
      }

    };

    div.appendChild(btn);

  }

  return div;
}

// ==========================================
// BÚSQUEDA DE PERSONAS
// ==========================================

$("isCompanion").addEventListener("change", () => {
  const enabled = $("isCompanion").checked;
  $("companionFields").classList.toggle("hidden", !enabled);
  ["patientRelationship", "patientName", "patientDui"].forEach(id => {
    const field = $(id);
    field.required = enabled;
    if (!enabled) field.value = "";
  });
});

$("searchPerson").addEventListener("click", searchPerson);

$("personId").addEventListener("keydown", e => {
  if (e.key === "Enter") searchPerson();
});

async function searchPerson() {

  const raw = $("personId").value.trim();

  if (!raw) {
    return msg("personStatus", "Ingresa DUI o afiliación.", "error");
  }

  try {

    const snap = await getDoc(
      doc(db, "personas", idKey(raw))
    );

    if (snap.exists()) {

      foundPerson = {
        id: snap.id,
        ...snap.data()
      };

      $("personName").value = foundPerson.nombre || "";
      $("personCompany").value = foundPerson.empresa || "";
      $("personType").value = foundPerson.tipoPersona || "";
      $("personPhone").value = foundPerson.telefono || "";

      msg(
        "personStatus",
        "Persona encontrada. Puedes actualizar los datos al guardar.",
        "success"
      );

    } else {

      foundPerson = null;

      $("personName").value = "";
      $("personCompany").value = "";
      $("personType").value = "";
      $("personPhone").value = "";

      msg(
        "personStatus",
        "No existe. Completa los datos para agregarla a la base compartida.",
        "success"
      );

    }

  } catch (e) {

    console.error("[PERSONAS] Buscar:", e);

    msg(
      "personStatus",
      `Error al buscar (${e.code || ""}): ${e.message}`,
      "error"
    );

  }

}

// ==========================================
// FORMULARIO DE CONSTANCIAS
// ==========================================

function readForm() {

  const v = {

    duiAfiliacion: $("personId").value.trim(),

    nombre: $("personName").value.trim(),

    empresa: $("personCompany").value.trim(),

    tipoPersona: $("personType").value || "No especificado",

    telefono: $("personPhone").value.trim(),

    esAcompanante: $("isCompanion").checked,
    parentescoPaciente: $("isCompanion").checked ? $("patientRelationship").value.trim() : "",
    nombrePaciente: $("isCompanion").checked ? $("patientName").value.trim() : "",
    duiPaciente: $("isCompanion").checked ? $("patientDui").value.trim() : "",

    fecha: $("issueDate").value,

    horaEntrada: readTimeControl("entryTime"),

    horaSalida: readTimeControl("exitTime"),

    motivosSeleccionados: [...document.querySelectorAll('input[name="reasonChoice"]:checked')]
      .map(el => ({ id: el.value, nombre: el.dataset.nombre || "" })),

    motivoIds: [...document.querySelectorAll('input[name="reasonChoice"]:checked')]
      .map(el => el.value),

    motivo: [...document.querySelectorAll('input[name="reasonChoice"]:checked')]
      .map(el => el.dataset.nombre || "").join(", "),

    quienEntregoId: $("staffSelect").value,

    quienEntrego:
      $("staffSelect").selectedOptions[0]?.textContent || "",

    observaciones: $("observations").value.trim()

  };

  const required = [
    "duiAfiliacion",
    "nombre",
    "empresa",
    "tipoPersona",
    "fecha",
    "horaEntrada",
    "horaSalida",
    "quienEntregoId"
  ];

  if (required.some(k => !v[k])) {
    throw new Error("Completa todos los campos obligatorios.");
  }

  if (v.esAcompanante && (!v.parentescoPaciente || !v.nombrePaciente || !v.duiPaciente)) {
    throw new Error("Completa parentesco, nombre y DUI del paciente.");
  }

  if (!v.motivosSeleccionados.length) {
    throw new Error("Selecciona al menos un motivo.");
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.fecha)) {
    throw new Error("Fecha inválida.");
  }

  return v;
}

$("saveConstancia").addEventListener("click", () => {
  if (savingConstancia) return;
  try {
    if (!currentUser || !currentCentre) {
      throw new Error("Sesión o centro no identificado.");
    }
    const v = readForm();
    const pkey = idKey(v.duiAfiliacion);
    if (!pkey) throw new Error("DUI o afiliación inválido.");

    // La cola se guarda primero en el navegador. El formulario queda libre
    // inmediatamente; la sincronización con Firebase continúa en segundo plano.
    const item = {
      queueId: `${Date.now()}_${Math.random().toString(36).slice(2,10)}`,
      firestoreId: doc(collection(db, "constancias")).id,
      v,
      pkey,
      foundPerson: !!foundPerson,
      centreId: centreId(),
      centreName: currentCentre.nombre,
      centreEmail: currentUser.email,
      userId: currentUser.uid,
      status: "pending",
      createdAt: new Date().toISOString(),
      error: ""
    };

    const nextQueue = [...constanciaQueue, item];
    localStorage.setItem(constanciaQueueStorageKey, JSON.stringify(nextQueue));
    const previous = constanciaQueue;
    constanciaQueue = nextQueue;
    renderConstanciaQueue();

    clearForm();
    toast("Constancia añadida a la cola. Puedes registrar la siguiente.");
    msg("saveMessage", "Registro recibido. Se enviará a Firebase en segundo plano.", "success");
    processConstanciaQueue();
  } catch (e) {
    console.error("[COLA] No se pudo encolar:", e);
    msg("saveMessage", `No se pudo preparar el registro: ${e.message || e}`, "error");
  }
});

// ==========================================
// DETECCIÓN DE DUPLICADOS
// ==========================================

function showDuplicate(data) {

  $("duplicateList").innerHTML =
    data.duplicates.map(d => `

      <div class="duplicate-record">

        <b>${esc(d.motivo)}</b><br>

        Fecha: ${esc(d.fecha)} ·
        Entrada: ${esc(displayTime12(d.horaEntrada))} ·
        Salida: ${esc(displayTime12(d.horaSalida))}<br>

        Entregó: ${esc(d.quienEntrego)}<br>

        Observaciones:
        ${esc(d.observaciones || "Sin observaciones registradas")}

      </div>

    `).join("");

  $("duplicateModal").classList.remove("hidden");

}

$("cancelDuplicate").addEventListener("click", () => {

  $("duplicateModal").classList.add("hidden");

  pendingDuplicate = null;

});

// ==========================================
// GUARDAR CONSTANCIA
// ==========================================

function loadConstanciaQueue() {
  try {
    const raw = localStorage.getItem(constanciaQueueStorageKey) || "[]";
    const parsed = JSON.parse(raw);
    constanciaQueue = Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    console.error("[COLA] No se pudo leer la cola local:", e);
    constanciaQueue = [];
  }
}

function persistConstanciaQueue() {
  try {
    localStorage.setItem(constanciaQueueStorageKey, JSON.stringify(constanciaQueue));
    return true;
  } catch (e) {
    console.error("[COLA] No se pudo guardar la cola:", e);
    msg("saveMessage", "El navegador no pudo guardar la cola local. Libera espacio o revisa el almacenamiento.", "error");
    return false;
  }
}

function renderConstanciaQueue() {
  const panel = $("syncQueuePanel");
  if (!panel) return;
  const pending = constanciaQueue.filter(x => x.status === "pending" || x.status === "sending" || x.status === "error").length;
  const done = constanciaQueue.filter(x => x.status === "done").length;
  const errors = constanciaQueue.filter(x => x.status === "error").length;
  const conflicts = constanciaQueue.filter(x => x.status === "duplicate").length;
  const total = constanciaQueue.length;
  panel.classList.toggle("hidden", total === 0);
  $("syncQueueCount").textContent = `${pending} pendientes · ${done} sincronizadas`;
  $("syncQueueProgress").style.width = total ? `${Math.round(done / total * 100)}%` : "0%";
  let status = constanciaQueueRunning ? "Enviando registros a Firebase en segundo plano…" : "La cola está guardada en este navegador.";
  if (!navigator.onLine) status = "Sin conexión. Los registros quedan guardados aquí hasta recuperar internet.";
  if (errors) status = `${errors} registro(s) necesitan reintento.`;
  if (conflicts) status = `${conflicts} posible(s) duplicado(s): revisa el historial antes de volver a registrarlos.`;
  if (!pending && !errors && !conflicts && done) status = "Todos los registros de la cola están sincronizados.";
  $("syncQueueStatus").textContent = status;
  $("syncQueueRetry").disabled = !navigator.onLine || constanciaQueueRunning || (!pending && !errors);
}

async function processConstanciaQueue() {
  if (constanciaQueueRunning || !currentUser || !currentCentre || !navigator.onLine) {
    renderConstanciaQueue();
    return;
  }
  constanciaQueueRunning = true;
  renderConstanciaQueue();
  try {
    while (true) {
      const item = constanciaQueue.find(x => x.status === "pending" || x.status === "error");
      if (!item) break;
      item.status = "sending";
      item.error = "";
      persistConstanciaQueue();
      renderConstanciaQueue();

      try {
        // Revisión de duplicados en segundo plano; no bloquea el formulario.
        const duplicateQ = query(
          collection(db, "constancias"),
          where("centroId", "==", item.centreId),
          where("personaKey", "==", item.pkey),
          where("fecha", "==", item.v.fecha)
        );
        const duplicateSnap = await getDocs(duplicateQ);
        if (!item.duplicateConfirmed && !duplicateSnap.empty) {
          item.status = "duplicate";
          item.error = "Ya existe una constancia para esta persona y fecha. Revisa el historial.";
          persistConstanciaQueue();
          renderConstanciaQueue();
          continue;
        }

        const personRef = doc(db, "personas", item.pkey);
        const constanciaRef = doc(db, "constancias", item.firestoreId);
        const batch = writeBatch(db);
        batch.set(personRef, {
          duiAfiliacion: item.v.duiAfiliacion,
          nombre: item.v.nombre,
          empresa: item.v.empresa,
          tipoPersona: item.v.tipoPersona,
          telefono: item.v.telefono,
          activo: true,
          actualizadoEn: serverTimestamp(),
          ...(!item.foundPerson ? {
            creadoEn: serverTimestamp(),
            creadoPor: item.userId
          } : {})
        }, { merge: true });
        batch.set(constanciaRef, {
          ...item.v,
          personaKey: item.pkey,
          personaId: item.pkey,
          centroId: item.centreId,
          centroNombre: item.centreName,
          correoCentro: item.centreEmail,
          creadoPor: item.userId,
          creadoEn: serverTimestamp(),
          estado: "emitida"
        });
        await batch.commit();
        item.status = "done";
        item.error = "";
        item.syncedAt = new Date().toISOString();
        persistConstanciaQueue();
        renderConstanciaQueue();
        toast(`Constancia de ${item.v.nombre} sincronizada.`);
      } catch (e) {
        console.error("[COLA] Error al sincronizar:", e);
        item.status = "error";
        item.error = e?.code === "resource-exhausted"
          ? "Cuota de Firebase agotada. Permanece guardada en este navegador."
          : (e.message || "Error de sincronización");
        persistConstanciaQueue();
        renderConstanciaQueue();
        // Evita reintentos en bucle. El usuario puede pulsar Reintentar.
        break;
      }
    }
  } finally {
    constanciaQueueRunning = false;
    persistConstanciaQueue();
    renderConstanciaQueue();
  }
}

$("syncQueueRetry").addEventListener("click", () => {
  constanciaQueue.forEach(item => {
    if (item.status === "error") item.status = "pending";
  });
  persistConstanciaQueue();
  processConstanciaQueue();
});
window.addEventListener("online", () => {
  constanciaQueue.forEach(item => {
    if (item.status === "error" && /cuota|network|offline|unavailable/i.test(item.error || "")) item.status = "pending";
  });
  persistConstanciaQueue();
  processConstanciaQueue();
});
window.addEventListener("beforeunload", persistConstanciaQueue);

function clearForm(clearMsg = true) {

  [
    "personId",
    "personName",
    "personCompany",
    "personPhone",
    "entryTime",
    "observations"
  ].forEach(id => $(id).value = "");

  $("personType").value = "";
  $("isCompanion").checked = false;
  $("companionFields").classList.add("hidden");
  ["patientRelationship", "patientName", "patientDui"].forEach(id => {
    $(id).value = "";
    $(id).required = false;
  });
  updateTimeAmPm("entryTime");
  document.querySelectorAll('input[name="reasonChoice"]').forEach(el => el.checked = false);
  $("staffSelect").value = "";

  $("issueDate").value = today();

  suggestExit();

  foundPerson = null;

  if (clearMsg) {
    msg("saveMessage", "");
  }

}

$("clearForm").addEventListener("click", () => clearForm());

// ==========================================
// HISTORIAL
// ==========================================

$("loadHistory").addEventListener("click", loadHistory);

// ==========================================
// REPORTE EXCEL MULTIMES
// ==========================================

const reportMonthNames = [
  "Enero", "Febrero", "Marzo", "Abril",
  "Mayo", "Junio", "Julio", "Agosto",
  "Septiembre", "Octubre", "Noviembre", "Diciembre"
];

$("exportMonthlyReport").addEventListener("click", async () => {

  const fromValue = $("reportMonthFrom").value;
  const toValue = $("reportMonthTo").value;

  if (!fromValue || !toValue) {
    return toast("Selecciona el mes inicial y el mes final.");
  }

  if (!window.XLSX) {
    return toast("No se pudo cargar el generador Excel.");
  }

  if (!centreId()) {
    return toast("No se ha identificado el centro.");
  }

  const [fromYear, fromMonth] = fromValue.split("-").map(Number);
  const [toYear, toMonth] = toValue.split("-").map(Number);

  if (toYear * 12 + toMonth < fromYear * 12 + fromMonth) {
    return toast("El mes final no puede ser anterior al inicial.");
  }

  const button = $("exportMonthlyReport");
  const originalText = button.textContent;

  button.disabled = true;
  button.textContent = "Generando Excel...";

  try {

    // Obtener todas las constancias del centro.
    // No utilizar el historial visual porque está limitado a 250.
    const snap = await getDocs(
      query(
        collection(db, "constancias"),
        where("centroId", "==", centreId())
      )
    );

    const records = snap.docs.map(d => ({
      id: d.id,
      ...d.data()
    }));

    const wb = window.XLSX.utils.book_new();

    const headers = [
      "Fecha",
      "Nombre completo",
      "DUI / Afiliación",
      "Empresa",
      "Tipo de persona",
      "Teléfono",
      "¿Es acompañante?",
      "Parentesco con el paciente",
      "Nombre del paciente",
      "DUI del paciente",
      "Motivo",
      "Hora de entrada",
      "Hora de salida",
      "Quién entregó",
      "Observaciones",
      "Centro",
      "Correo del centro",
      "Estado",
      "ID de constancia"
    ];

    let total = 0;

    for (
      let y = fromYear, m = fromMonth;
      y * 12 + m <= toYear * 12 + toMonth;
    ) {

      const ym = `${y}-${String(m).padStart(2, "0")}`;

      const monthRows = records
        .filter(r =>
          typeof r.fecha === "string" &&
          r.fecha.startsWith(ym)
        )
        .sort((a, b) =>
          String(a.fecha).localeCompare(String(b.fecha)) ||
          String(a.horaEntrada || "").localeCompare(
            String(b.horaEntrada || "")
          )
        );

      const data = monthRows.map(r => [
        r.fecha || "",
        r.nombre || "",
        r.duiAfiliacion || "",
        r.empresa || "",
        r.tipoPersona || "",
        r.telefono || "",
        r.esAcompanante ? "Sí" : "No",
        r.parentescoPaciente || "",
        r.nombrePaciente || "",
        r.duiPaciente || "",
        r.motivo || "",
        displayTime12(r.horaEntrada),
        displayTime12(r.horaSalida),
        r.quienEntrego || "",
        r.observaciones || "",
        r.centroNombre || currentCentre.nombre || centreId(),
        r.correoCentro || "",
        r.estado || "",
        r.id
      ]);

      const ws = window.XLSX.utils.aoa_to_sheet([
        headers,
        ...data
      ]);

      ws["!autofilter"] = {
        ref: ws["!ref"] || "A1:O1"
      };

      ws["!freeze"] = {
        xSplit: 0,
        ySplit: 1
      };

      ws["!cols"] = [
        { wch: 12 },
        { wch: 30 },
        { wch: 19 },
        { wch: 30 },
        { wch: 20 },
        { wch: 16 },
        { wch: 16 },
        { wch: 24 },
        { wch: 30 },
        { wch: 19 },
        { wch: 25 },
        { wch: 16 },
        { wch: 16 },
        { wch: 25 },
        { wch: 40 },
        { wch: 28 },
        { wch: 30 },
        { wch: 14 },
        { wch: 30 }
      ];

      const sheetName =
        `${reportMonthNames[m - 1]} ${y}`.slice(0, 31);

      window.XLSX.utils.book_append_sheet(
        wb,
        ws,
        sheetName
      );

      total += monthRows.length;

      m++;

      if (m > 12) {
        m = 1;
        y++;
      }
    }

    const filename =
      `Reporte_Constancias_${fromValue}_a_${toValue}.xlsx`;

    window.XLSX.writeFile(wb, filename);

    toast(
      `Excel generado: ${total} constancia(s) en ${wb.SheetNames.length} hoja(s).`
    );

  } catch (error) {

    console.error("[REPORTE EXCEL]", error);

    toast(
      `No se pudo generar el Excel: ${error.code || ""} ${error.message || error}`
    );

  } finally {

    button.disabled = false;
    button.textContent = originalText;

  }

});


async function loadHistory() {
  try {
    if (!centreId()) {
      throw new Error("El centro no tiene configurado centroId.");
    }

    const qy = query(
      collection(db, "constancias"),
      where("centroId", "==", centreId())
    );

    const snap = await getDocs(qy);
    const term = norm($("historySearch").value);

    const rows = snap.docs.map(d => ({
      id: d.id,
      ...d.data()
    }))
    .filter(d =>
      (!$("historyDate").value ||
        d.fecha === $("historyDate").value) &&
      (!term ||
        [d.nombre, d.duiAfiliacion, d.motivo, d.nombrePaciente, d.duiPaciente, d.parentescoPaciente]
          .some(x => norm(x).includes(term)))
    )
    .sort((a, b) => {
      const ta = a.creadoEn?.toMillis?.() || 0;
      const tb = b.creadoEn?.toMillis?.() || 0;
      return tb - ta;
    })
    .slice(0, 250);

    $("historyRows").innerHTML = rows.length
      ? rows.map(d => `
          <tr>
            <td>${esc(d.fecha)}</td>
            <td>${esc(d.nombre)}</td>
            <td>${esc(d.duiAfiliacion)}</td>
            <td>${esc(d.motivo)}${d.esAcompanante ? `<br><small>Acompañante de: ${esc(d.nombrePaciente || "")} · DUI: ${esc(d.duiPaciente || "")}</small>` : ""}</td>
            <td>
              ${esc(displayTime12(d.horaEntrada))} – ${esc(displayTime12(d.horaSalida))}
            </td>
            <td>
              <div class="history-actions">
                <button
                  class="btn tiny secondary"
                  type="button"
                  data-print="${esc(d.id)}">
                  Imprimir
                </button>

                ${isAdmin ? `
                  <button
                    class="btn tiny danger"
                    type="button"
                    data-delete-constancia="${esc(d.id)}">
                    Eliminar
                  </button>
                ` : ""}
              </div>
            </td>
          </tr>
        `).join("")
      : `
          <tr>
            <td colspan="6" class="empty">
              No se encontraron registros.
            </td>
          </tr>
        `;

    // Botón imprimir
    $("historyRows")
      .querySelectorAll("[data-print]")
      .forEach(button => {
        button.addEventListener("click", () => {
          const record = rows.find(
            x => x.id === button.dataset.print
          );

          if (record) printRecord(record);
        });
      });

    // Botón eliminar: solo administrador
    $("historyRows")
      .querySelectorAll("[data-delete-constancia]")
      .forEach(button => {
        button.addEventListener("click", async () => {
          if (!isAdmin) {
            return toast(
              "Solo administración puede eliminar constancias."
            );
          }

          const record = rows.find(
            x => x.id === button.dataset.deleteConstancia
          );

          if (!record) {
            return toast("No se encontró la constancia.");
          }

          const confirmed = confirm(
            `¿Eliminar definitivamente esta constancia?\n\n` +
            `Nombre: ${record.nombre || ""}\n` +
            `DUI: ${record.duiAfiliacion || ""}\n` +
            `Fecha: ${record.fecha || ""}\n\n` +
            `Esta acción no se puede deshacer.`
          );

          if (!confirmed) return;

          button.disabled = true;
          button.textContent = "Eliminando...";

          try {
            await deleteDoc(
              doc(db, "constancias", record.id)
            );

            toast("Constancia eliminada correctamente.");
            await loadHistory();

          } catch (error) {
            console.error(
              "[ELIMINAR CONSTANCIA]",
              error
            );

            toast(
              `No se pudo eliminar: ${
                error.code || ""
              } ${error.message || error}`
            );

            button.disabled = false;
            button.textContent = "Eliminar";
          }
        });
      });

  } catch (error) {
    console.error("[HISTORIAL]", error);

    toast(
      `No se pudo cargar el historial: ${
        error.code || ""
      } ${error.message || error}`
    );
  }
}

// ==========================================
// IMPRESIÓN DE CONSTANCIAS
// ==========================================

function printRecord(d) {

  if (!d) return;

  const w = window.open(
    "",
    "_blank",
    "width=800,height=900"
  );

  if (!w) {
    return toast("El navegador bloqueó la ventana de impresión.");
  }

  w.document.write(`

    <html>

    <head>

      <title>Constancia ISSS</title>

      <style>

        body {
          font: 15px Arial;
          padding: 45px;
          color: #172536;
        }

        h1 {
          text-align: center;
          color: #123d70;
        }

        hr {
          margin: 25px 0;
        }

        p {
          line-height: 1.8;
        }

        .foot {
          margin-top: 70px;
          text-align: center;
        }

      </style>

    </head>

    <body>

      <h1>
        INSTITUTO SALVADOREÑO DEL SEGURO SOCIAL
      </h1>

      <h2 style="text-align:center">
        CONSTANCIA
      </h2>

      <hr>

      <p>
        Por medio de la presente se hace constar que
        <b>${esc(d.nombre)}</b>,
        DUI/Afiliación
        <b>${esc(d.duiAfiliacion)}</b>,
        empresa
        <b>${esc(d.empresa)}</b>,
        tipo de persona
        <b>${esc(d.tipoPersona)}</b>,
        se presentó por el siguiente motivo:
        <b>${esc(d.motivo)}</b>.
      </p>

      ${d.esAcompanante ? `
      <p><b>Datos del paciente:</b><br>
        Parentesco: ${esc(d.parentescoPaciente || "")}<br>
        Nombre del paciente: ${esc(d.nombrePaciente || "")}<br>
        DUI del paciente: ${esc(d.duiPaciente || "")}
      </p>` : ""}

      <p>
        Fecha: ${esc(d.fecha)}<br>
        Hora de entrada: ${esc(displayTime12(d.horaEntrada))}<br>
        Hora de salida: ${esc(displayTime12(d.horaSalida))}<br>
        Centro: ${esc(d.centroNombre)}<br>
        Entregó: ${esc(d.quienEntrego)}
      </p>

      <p>
        Observaciones:
        ${esc(d.observaciones || "Ninguna")}
      </p>

      <div class="foot">
        ____________________________<br>
        ${esc(d.quienEntrego)}<br><br>
        <small>by: Marcenaro</small>
      </div>

      <script>
        window.onload = () => window.print();
      <\/script>

    </body>

    </html>

  `);

  w.document.close();

}

// ==========================================
// DIRECTORIO CENTRAL DE PERSONAS
// ==========================================

function clearPersonEditor() {
  ["personRecordId", "personRecordDui", "personRecordName", "personRecordCompany", "personRecordPhone"].forEach(id => {
    const el = $(id); if (el) el.value = "";
  });
  if ($("personRecordType")) $("personRecordType").value = "";
  if ($("savePersonRecord")) $("savePersonRecord").textContent = "Guardar persona";
  if ($("personEditorTitle")) $("personEditorTitle").textContent = "Agregar persona a la base";
}

async function searchPeople() {
  const raw = $("peopleSearch").value.trim();
  const term = norm(raw);
  if (term.length < 2) {
    toast("Escribe al menos 2 caracteres para buscar.");
    return;
  }
  const body = $("peopleRows");
  body.innerHTML = '<tr><td colspan="6" class="empty">Buscando...</td></tr>';
  try {
    let docs = [];
    const exactKey = idKey(raw);
    // La búsqueda exacta por DUI/afiliación usa el ID del documento.
    if (exactKey) {
      const exact = await getDoc(doc(db, "personas", exactKey));
      if (exact.exists()) docs.push(exact);
    }
    // Para nombres o coincidencias parciales se consulta el directorio autorizado
    // y se filtra localmente. No se usa orderBy/limit que requiera índices extra.
    if (!docs.length || !/^[0-9-]+$/.test(raw)) {
      const snap = await getDocs(collection(db, "personas"));
      docs = snap.docs.filter(d => {
        const x = d.data();
        return norm(x.nombre).includes(term) ||
          norm(x.duiAfiliacion).includes(term) ||
          norm(x.empresa).includes(term);
      });
    }
    const rows = docs.map(d => ({id:d.id, ...d.data()}))
      .sort((a,b) => String(a.nombre||"").localeCompare(String(b.nombre||""), "es", {sensitivity:"base"}));
    body.innerHTML = rows.length ? rows.map(d => `
      <tr>
        <td>${esc(d.nombre)}</td>
        <td>${esc(d.duiAfiliacion)}</td>
        <td>${esc(d.empresa)}</td>
        <td>${esc(d.tipoPersona || "No especificado")}</td>
        <td>${esc(d.telefono || "—")}</td>
        <td><button class="btn tiny secondary" type="button" data-edit-person="${esc(d.id)}">Editar</button></td>
      </tr>`).join("") : '<tr><td colspan="6" class="empty">Sin resultados.</td></tr>';
  } catch (e) {
    console.error("[PERSONAS] Consulta:", e);
    body.innerHTML = '<tr><td colspan="6" class="empty">No se pudo consultar el directorio.</td></tr>';
    toast(`Error consultando personas: ${e.code || ""} ${e.message || e}`);
  }
}

$("searchPeople").addEventListener("click", searchPeople);
$("peopleSearch").addEventListener("keydown", e => {
  if (e.key === "Enter") searchPeople();
});

$("savePersonRecord").addEventListener("click", async () => {
  try {
    if (!currentUser || !currentCentre) throw new Error("Debes iniciar sesión con un centro autorizado.");
    const dui = $("personRecordDui").value.trim();
    const nombre = $("personRecordName").value.trim();
    const empresa = $("personRecordCompany").value.trim();
    const tipoPersona = $("personRecordType").value || "No especificado";
    const telefono = $("personRecordPhone").value.trim();
    const key = idKey(dui);
    if (!key) throw new Error("Escribe un DUI o número de afiliación válido.");
    if (!nombre || !empresa) throw new Error("Nombre y empresa son obligatorios.");
    const existingId = $("personRecordId").value.trim();
    if (existingId && existingId !== key) {
      throw new Error("No se permite cambiar el DUI/afiliación al editar. Crea un registro nuevo si corresponde.");
    }
    const ref = doc(db, "personas", key);
    const current = await getDoc(ref);
    const payload = {
      duiAfiliacion: dui,
      nombre,
      empresa,
      tipoPersona,
      telefono,
      activo: true,
      actualizadoEn: serverTimestamp(),
      ...(current.exists() ? {} : {creadoEn: serverTimestamp(), creadoPor: currentUser.uid})
    };
    await setDoc(ref, payload, {merge:true});
    clearPersonEditor();
    toast(current.exists() ? "Persona actualizada." : "Persona agregada a la base compartida.");
    $("peopleSearch").value = dui;
    await searchPeople();
  } catch (e) {
    console.error("[PERSONAS] Guardado:", e);
    toast(`No se pudo guardar la persona: ${e.code || ""} ${e.message || e}`);
  }
});

$("clearPersonRecord").addEventListener("click", clearPersonEditor);

$("peopleRows").addEventListener("click", async e => {
  const btn = e.target.closest("[data-edit-person]");
  if (!btn) return;
  try {
    const snap = await getDoc(doc(db, "personas", btn.dataset.editPerson));
    if (!snap.exists()) throw new Error("El registro ya no existe.");
    const d = snap.data();
    $("personRecordId").value = snap.id;
    $("personRecordDui").value = d.duiAfiliacion || "";
    $("personRecordName").value = d.nombre || "";
    $("personRecordCompany").value = d.empresa || "";
    $("personRecordType").value = d.tipoPersona || "";
    $("personRecordPhone").value = d.telefono || "";
    $("personEditorTitle").textContent = "Editar persona";
    $("savePersonRecord").textContent = "Guardar cambios";
    $("personRecordName").focus();
  } catch (err) {
    console.error("[PERSONAS] Edición:", err);
    toast(`No se pudo abrir el registro: ${err.message || err}`);
  }
});
