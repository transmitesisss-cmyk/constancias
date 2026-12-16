// RELEASE 20261210-9 — companion patient details — stable queries, central people directory create/edit, import support.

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
  writeBatch,
  addDoc,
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
let syncQueueItems = [];
let syncQueueBusy = false;
let syncQueueKey = "";
let syncPanelHideTimer = null;
let syncPanelManuallyOpened = false;

let currentCentre = null;
let isAdmin = false;
let foundPerson = null;
let pendingDuplicate = null;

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

let toastTimer = null;
const toast = (text, type = "info") => {
  const e = $("toast"); if (!e) return;
  const config={success:["✓","Listo"],error:["!","Ocurrió un problema"],warning:["⚠","Atención"],info:["i","Información"]};
  const [symbol,title]=config[type]||config.info; e.replaceChildren();
  const icon=document.createElement("span"); icon.className="toast-icon"; icon.textContent=symbol;
  const content=document.createElement("span"); content.className="toast-content";
  const heading=document.createElement("strong"); heading.className="toast-title"; heading.textContent=title;
  const body=document.createElement("span"); body.className="toast-message"; body.textContent=String(text??"");
  const progress=document.createElement("span"); progress.className="toast-progress";
  content.append(heading,body); e.append(icon,content,progress);
  e.className=`toast toast-${type}`; e.setAttribute("role",type==="error"?"alert":"status"); e.classList.remove("hidden");
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>{e.classList.add("toast-leaving");setTimeout(()=>{e.classList.add("hidden");e.classList.remove("toast-leaving");},260);},4600);
};

function showValidationModal(message) {
  const modal = $("validationModal");
  if (!modal) {
    toast(message, "warning");
    return;
  }
  $("validationMessage").textContent = message;
  modal.classList.remove("hidden");
}

$("closeValidationModal").addEventListener("click", () => {
  $("validationModal").classList.add("hidden");
});

$("validationModal").addEventListener("click", e => {
  if (e.target === $("validationModal")) $("validationModal").classList.add("hidden");
});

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

    syncQueueKey = `isss_queue_${currentCentre.centroId || currentCentre.id}`;
    loadSyncQueue();
    renderSyncQueue();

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
    $("exitDate").value = today();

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

    console.info("[INICIO] Acceso completado.");
    processSyncQueue();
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
    admin: "Gestión de motivos y personal",
    beta: "BETA · Nueva constancia"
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

function updateExitNow() {
  setTimeControl("exitTime", new Date());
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
$("updateExitNow").addEventListener("click", updateExitNow);
$("entryTime").value = "";
$("exitTime").value = "";
updateTimeAmPm("entryTime");
updateTimeAmPm("exitTime");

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
    const selected = [...document.querySelectorAll('input[name="reasonChoice"]:checked')];
    const count = selected.length;
    if (countLabel) countLabel.textContent = count ? `${count} motivo${count === 1 ? "" : "s"} seleccionado${count === 1 ? "" : "s"}` : "Ningún motivo seleccionado";

    // Mostrar los motivos seleccionados como etiquetas removibles, sin borrar
    // el motivo del catálogo del centro.
    const chips = $("selectedReasonChips");
    if (chips) {
      chips.innerHTML = "";
      chips.classList.toggle("has-items", count > 0);
      selected.forEach(input => {
        const chip = document.createElement("span");
        chip.className = "selected-reason-chip";
        const name = document.createElement("span");
        name.textContent = input.dataset.nombre || input.value;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "selected-reason-remove";
        remove.textContent = "×";
        remove.setAttribute("aria-label", `Quitar ${input.dataset.nombre || "motivo"} de la selección`);
        remove.title = "Quitar de la selección";
        remove.addEventListener("click", () => {
          input.checked = false;
          updateReasonCount();
        });
        chip.append(name, remove);
        chips.appendChild(chip);
      });
    }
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
        managedRow(
          data.nombre,
          async () => {
            await updateDoc(doc(db, "motivos", d.id), { activo: false });
            await loadMotives();
            toast("Motivo desactivado.");
          },
          async () => {
            const nuevoNombre = prompt("Editar motivo:", data.nombre || "");
            if (nuevoNombre === null) return;
            const limpio = nuevoNombre.trim();
            if (!limpio) return toast("El nombre del motivo no puede quedar vacío.");
            const repetidos = motiveDocs.filter(x => x.id !== d.id && norm(x.data().nombre) === norm(limpio));
            if (repetidos.length) return toast("Ya existe otro motivo con ese nombre.");
            await updateDoc(doc(db, "motivos", d.id), { nombre: limpio, actualizadoEn: serverTimestamp() });
            await loadMotives();
            toast("Motivo actualizado correctamente.");
          }
        )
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
          await updateDoc(doc(db, "personal", d.id), { activo: false });
          await loadStaff();
          toast("Personal desactivado.");
        },
        async () => {
          const nuevoNombre = prompt("Editar nombre del personal:", data.nombre || "");
          if (nuevoNombre === null) return;
          const limpio = nuevoNombre.trim();
          if (!limpio) return toast("El nombre no puede quedar vacío.");
          const repetidos = staffDocs.filter(x => x.id !== d.id && norm(x.data().nombre) === norm(limpio));
          if (repetidos.length) return toast("Esta persona ya está registrada.");
          await updateDoc(doc(db, "personal", d.id), { nombre: limpio, actualizadoEn: serverTimestamp() });
          await loadStaff();
          toast("Personal actualizado correctamente.");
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

function managedRow(name, remove, edit) {
  const div = document.createElement("div");
  div.className = "managed-item";

  const span = document.createElement("span");
  span.textContent = name;
  div.appendChild(span);

  // Solo administradores pueden editar o desactivar catálogos.
  if (isAdmin) {
    const actions = document.createElement("div");
    actions.className = "managed-actions";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.textContent = "Editar";
    editBtn.className = "btn tiny secondary";
    editBtn.onclick = async () => {
      try {
        await edit?.();
      } catch (e) {
        console.error("[GESTIÓN] Error editando:", e);
        toast(`No se pudo editar: ${e.message || e}`);
      }
    };
    actions.appendChild(editBtn);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.textContent = "Desactivar";
    removeBtn.className = "btn tiny secondary";
    removeBtn.onclick = async () => {
      if (!confirm(`¿Deseas desactivar "${name}"?`)) return;
      try {
        await remove?.();
      } catch (e) {
        console.error("[GESTIÓN] Error:", e);
        toast(`No se pudo desactivar: ${e.message || e}`);
      }
    };
    actions.appendChild(removeBtn);
    div.appendChild(actions);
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
  const raw=$("personId").value.trim(), button=$("searchPerson"), originalLabel=button.innerHTML;
  if(!raw){toast("Escribe un DUI o número de afiliación para iniciar la búsqueda.","warning");$("personId").focus();return;}
  button.disabled=true; button.classList.add("is-searching"); button.innerHTML='<span class="search-spinner" aria-hidden="true"></span> Buscando…';
  msg("personStatus","Consultando la base compartida de personas…","loading");
  try {
    let snap=null; const normalizedKey=idKey(raw);
    if(/^[0-9-]+$/.test(raw)) snap=await getDoc(doc(db,"personas",normalizedKey));
    else {
      const peopleSnap=await getDocs(collection(db,"personas")), term=norm(raw);
      const matches=peopleSnap.docs.filter(d=>norm(d.data().nombre||"").includes(term));
      if(matches.length===1) snap=matches[0];
      else if(matches.length>1){foundPerson=null;msg("personStatus",`Se encontraron ${matches.length} coincidencias. Usa el DUI o afiliación exactos.`,"warning");toast(`Hay ${matches.length} personas con nombres similares. Usa el DUI o afiliación para identificar la correcta.`,"warning");return;}
    }
    if(snap&&snap.exists()){
      foundPerson={id:snap.id,...snap.data()};
      $("personName").value=foundPerson.nombre||""; $("personCompany").value=foundPerson.empresa||"";
      $("personType").value=foundPerson.tipoPersona||""; $("personPhone").value=foundPerson.telefono||"";
      $("personName").classList.add("field-found");
      msg("personStatus","Registro localizado. Puedes revisar o actualizar sus datos al guardar.","success");
      toast(`Persona encontrada: ${foundPerson.nombre||"registro localizado"}. Datos cargados correctamente.`,"success");
    }else{
      foundPerson=null; $("personName").value=""; $("personCompany").value=""; $("personType").value=""; $("personPhone").value="";
      $("personName").classList.remove("field-found");
      msg("personStatus","No hay coincidencias. Completa los datos para crear el registro de esta persona.","warning");
      toast("No encontramos a esta persona. Puedes completar sus datos y continuar con el registro.","warning"); $("personName").focus();
    }
  }catch(e){
    console.error("[PERSONAS] Buscar:",e);
    msg("personStatus","No fue posible consultar la base de personas. Verifica la conexión e inténtalo de nuevo.","error");
    toast(`No se pudo completar la búsqueda${e.code?` (${e.code})`:""}. ${e.message||"Inténtalo nuevamente."}`,"error");
  }finally{button.disabled=false;button.classList.remove("is-searching");button.innerHTML=originalLabel;}
}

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
    fechaEntrada: $("issueDate").value,
    fechaSalida: $("exitDate").value,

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
    "fecha",
    "fechaEntrada",
    "fechaSalida",
    "horaEntrada",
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

  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.fechaEntrada) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(v.fechaSalida)) {
    throw new Error("Verifica las fechas de entrada y salida.");
  }
  if (v.fechaSalida < v.fechaEntrada) {
    throw new Error("La fecha de salida no puede ser anterior a la fecha de entrada. Si salió después de medianoche, selecciona el día siguiente.");
  }

  return v;
}

$("saveConstancia").addEventListener("click", () => {
  try {
    if (!currentUser || !currentCentre) throw new Error("Sesión o centro no identificado.");
    const v = readForm();
    const pkey = idKey(v.duiAfiliacion);
    if (!pkey) throw new Error("DUI o afiliación inválido.");

    const item = {
      queueId: `${Date.now()}_${Math.random().toString(36).slice(2,10)}`,
      constanciaId: doc(collection(db, "constancias")).id,
      personKey: pkey,
      personExists: !!foundPerson,
      data: v,
      centreId: centreId(),
      centreName: currentCentre.nombre || "",
      centreEmail: currentUser.email || "",
      userId: currentUser.uid,
      status: "pending",
      error: "",
      createdAt: new Date().toISOString()
    };

    const updated = [...syncQueueItems, item];
    localStorage.setItem(syncQueueKey, JSON.stringify(updated));
    syncQueueItems = updated;
    renderSyncQueue();

    clearForm(false);
    msg("saveMessage", "Constancia recibida y guardada en la cola local. Puedes registrar la siguiente.", "success");
    toast("Añadida a la cola. Puedes continuar con la siguiente persona.");
    processSyncQueue();
  } catch (e) {
    console.error("[COLA] No se pudo agregar el registro:", e);
    const message = e.message || "Revisa los datos del formulario.";
    msg("saveMessage", message, "error");
    if (/Completa|obligatorio|inválido|Selecciona|Fecha inválida|parentesco/i.test(message)) {
      showValidationModal(message);
    } else {
      toast(`No se pudo agregar la constancia: ${message}`, "error");
    }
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

        Entrada: ${esc(d.fechaEntrada || d.fecha)} · ${esc(displayTime12(d.horaEntrada))}<br>
        Salida: ${esc(d.fechaSalida || d.fecha)} · ${esc(displayTime12(d.horaSalida))}<br>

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

function loadSyncQueue() {
  try {
    const saved = JSON.parse(localStorage.getItem(syncQueueKey) || "[]");
    syncQueueItems = Array.isArray(saved) ? saved : [];
    // Recuperar envíos interrumpidos al cerrar o recargar el navegador.
    syncQueueItems.forEach(x => { if (x.status === "sending") x.status = "pending"; });
    persistSyncQueue();
  } catch (e) {
    console.error("[COLA] No se pudo leer la cola:", e);
    syncQueueItems = [];
  }
}

function persistSyncQueue() {
  try {
    localStorage.setItem(syncQueueKey, JSON.stringify(syncQueueItems));
    return true;
  } catch (e) {
    console.error("[COLA] No se pudo guardar localmente:", e);
    msg("saveMessage", "El navegador no pudo conservar la cola. No cierres esta pestaña y revisa el almacenamiento.", "error");
    return false;
  }
}

function renderSyncQueue() {
  const panel = $("syncQueuePanel");
  const reopen = $("syncQueueReopen");
  if (!panel) return;
  const pending = syncQueueItems.filter(x => ["pending","sending","error","duplicate"].includes(x.status)).length;
  const done = syncQueueItems.filter(x => x.status === "done").length;
  const errors = syncQueueItems.filter(x => x.status === "error").length;
  const duplicates = syncQueueItems.filter(x => x.status === "duplicate").length;
  const completed = syncQueueItems.length > 0 && pending === 0 && done > 0 && !syncQueueBusy && !errors && !duplicates;
  $("syncQueueCounts").textContent = `${pending} pendientes · ${done} sincronizadas`;
  $("syncQueueProgress").style.width = syncQueueItems.length ? `${Math.round(done / syncQueueItems.length * 100)}%` : "0%";
  let message = syncQueueBusy ? "Sincronizando registros con Firebase…" : "Los registros pendientes están conservados en este navegador.";
  if (!navigator.onLine) message = "Sin conexión. Los registros permanecen en la cola local.";
  if (errors) message = `${errors} registro(s) necesitan reintento.`;
  if (duplicates) message = `${duplicates} posible(s) duplicado(s). Confirma si deseas enviarlos también.`;
  if (completed) message = "¡Sincronización completada! Todos los registros fueron confirmados por Firebase.";
  $("syncQueueMessage").textContent = message;
  $("syncQueueRetry").disabled = syncQueueBusy || !navigator.onLine || (!errors && !pending);
  $("syncQueueSendDuplicates").classList.toggle("hidden", duplicates === 0);
  $("syncQueueSendDuplicates").disabled = syncQueueBusy || !navigator.onLine;
  if (pending > 0 || syncQueueBusy || errors || duplicates) {
    if (syncPanelHideTimer) clearTimeout(syncPanelHideTimer);
    syncPanelHideTimer = null;
    syncPanelManuallyOpened = false;
    panel.classList.remove("hidden");
    if (reopen) reopen.classList.add("hidden");
  } else if (completed) {
    if (!syncPanelManuallyOpened && !syncPanelHideTimer && !panel.classList.contains("hidden")) {
      syncPanelHideTimer = setTimeout(() => {
        panel.classList.add("hidden");
        if (reopen) { reopen.textContent = "✓ Sincronizado"; reopen.classList.remove("hidden"); }
        syncPanelHideTimer = null;
      }, 3000);
    }
    if (reopen) reopen.textContent = "✓ Sincronizado";
  } else {
    panel.classList.add("hidden");
    if (reopen) reopen.classList.add("hidden");
  }
}

$("syncQueueReopen")?.addEventListener("click", () => {
  if (syncPanelHideTimer) clearTimeout(syncPanelHideTimer);
  syncPanelHideTimer = null;
  syncPanelManuallyOpened = true;
  $("syncQueuePanel")?.classList.remove("hidden");
  $("syncQueueReopen")?.classList.add("hidden");
});

async function processSyncQueue() {
  if (syncQueueBusy || !currentUser || !currentCentre || !navigator.onLine) {
    renderSyncQueue();
    return;
  }
  syncQueueBusy = true;
  renderSyncQueue();
  try {
    while (navigator.onLine) {
      const item = syncQueueItems.find(x => x.status === "pending");
      if (!item) break;
      item.status = "sending";
      persistSyncQueue();
      renderSyncQueue();

      try {
        // Consulta acotada por centro, persona y fecha para detectar duplicados.
        const duplicateQuery = query(
          collection(db, "constancias"),
          where("centroId", "==", item.centreId),
          where("personaKey", "==", item.personKey),
          where("fecha", "==", item.data.fecha)
        );
        const duplicateSnap = await getDocs(duplicateQuery);
        if (!item.forceDuplicate && !duplicateSnap.empty) {
          item.status = "duplicate";
          item.error = "Ya hay una constancia de esta persona en esta fecha.";
          item.duplicatesFound = duplicateSnap.size;
          persistSyncQueue();
          renderSyncQueue();
          continue;
        }

        const batch = writeBatch(db);
        const personRef = doc(db, "personas", item.personKey);
        const constanciaRef = doc(db, "constancias", item.constanciaId);
        const v = item.data;
        batch.set(personRef, {
          duiAfiliacion: v.duiAfiliacion,
          nombre: v.nombre,
          empresa: v.empresa,
          tipoPersona: v.tipoPersona || "No especificado",
          telefono: v.telefono || "",
          activo: true,
          actualizadoEn: serverTimestamp(),
          ...(!item.personExists ? { creadoEn: serverTimestamp(), creadoPor: item.userId } : {})
        }, { merge: true });
        batch.set(constanciaRef, {
          ...v,
          personaKey: item.personKey,
          personaId: item.personKey,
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
        persistSyncQueue();
        renderSyncQueue();
        toast(`Constancia de ${v.nombre} sincronizada en Firebase.`, "success");
      } catch (e) {
        console.error("[COLA] Error sincronizando:", e);
        item.status = "error";
        item.error = e?.code === "resource-exhausted"
          ? "Cuota de Firebase agotada. Sigue pendiente en este navegador."
          : (e.message || "Error de sincronización.");
        persistSyncQueue();
        renderSyncQueue();
        toast(`No se pudo sincronizar ${item.data?.nombre || "la constancia"}: ${item.error}`, "error");
        break;
      }
    }
  } finally {
    syncQueueBusy = false;
    persistSyncQueue();
    renderSyncQueue();
  }
}

$("syncQueueRetry").addEventListener("click", () => {
  syncQueueItems.forEach(x => { if (x.status === "error") x.status = "pending"; });
  persistSyncQueue();
  toast("Reintentando sincronización de registros pendientes.", "info");
  processSyncQueue();
});

$("syncQueueSendDuplicates").addEventListener("click", () => {
  const count = syncQueueItems.filter(x => x.status === "duplicate").length;
  if (!count || !confirm(`Se encontraron ${count} posible(s) duplicado(s). ¿Deseas guardar también estas constancias?`)) return;
  syncQueueItems.forEach(x => {
    if (x.status === "duplicate") {
      x.status = "pending";
      x.forceDuplicate = true;
    }
  });
  persistSyncQueue();
  processSyncQueue();
});

window.addEventListener("online", () => {
  syncQueueItems.forEach(x => {
    if (x.status === "error" && /quota|network|offline|unavailable/i.test(x.error || "")) x.status = "pending";
  });
  persistSyncQueue();
  processSyncQueue();
});
window.addEventListener("offline", () => {
  renderSyncQueue();
  if (syncQueueItems.some(x => ["pending","sending","error"].includes(x.status))) {
    toast("Sin conexión. Los registros nuevos quedarán pendientes en este navegador.", "warning");
  }
});
window.addEventListener("online", () => toast("Conexión recuperada. Reanudando sincronización.", "success"));
window.addEventListener("beforeunload", persistSyncQueue);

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
  $("exitDate").value = today();
  $("exitTime").value = "";
  updateTimeAmPm("exitTime");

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
              <small>Entrada: ${esc(d.fechaEntrada || d.fecha)} · ${esc(displayTime12(d.horaEntrada))}</small><br>
              <small>Salida: ${esc(d.fechaSalida || d.fecha)} · ${esc(displayTime12(d.horaSalida))}</small>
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
        Fecha de entrada: ${esc(d.fechaEntrada || d.fecha)}<br>
        Hora de entrada: ${esc(displayTime12(d.horaEntrada))}<br>
        Fecha de salida: ${esc(d.fechaSalida || d.fecha)}<br>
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


// ==========================================
// BETA — CONSTANCIA DIGITAL SOBRE PLANTILLA
// ==========================================
(() => {
  const fields = ["betaName","betaAffiliation","betaDate","betaCompany","betaEntry","betaExit","betaReason","betaResponsible"];
  const templateDefault = "./plantilla-constancia.webp";
  let customTemplateUrl = null;
  const image = document.getElementById("betaDocumentImage");
  const preview = document.getElementById("betaDocument");
  if (!image || !preview) return;

  const adjust = { rotation: 0, zoom: 1, x: 0, y: 0 };
  const updateImageTransform = () => {
    image.style.transform = `translate(${adjust.x}%, ${adjust.y}%) rotate(${adjust.rotation}deg) scale(${adjust.zoom})`;
    document.getElementById("betaZoomValue").textContent = `${Math.round(adjust.zoom*100)}%`;
    document.getElementById("betaXValue").textContent = `${adjust.x}`;
    document.getElementById("betaYValue").textContent = `${adjust.y}`;
  };
  const resetImageAdjustments = () => {
    adjust.rotation = 0; adjust.zoom = 1; adjust.x = 0; adjust.y = 0;
    document.getElementById("betaZoom").value = 100;
    document.getElementById("betaImageX").value = 0;
    document.getElementById("betaImageY").value = 0;
    updateImageTransform();
  };
  document.getElementById("betaRotateLeft")?.addEventListener("click", () => {
    adjust.rotation = (adjust.rotation - 90 + 360) % 360; updateImageTransform();
  });
  document.getElementById("betaRotateRight")?.addEventListener("click", () => {
    adjust.rotation = (adjust.rotation + 90) % 360; updateImageTransform();
  });
  document.getElementById("betaResetImage")?.addEventListener("click", resetImageAdjustments);
  document.getElementById("betaZoom")?.addEventListener("input", e => {
    adjust.zoom = Number(e.target.value)/100; updateImageTransform();
  });
  document.getElementById("betaImageX")?.addEventListener("input", e => {
    adjust.x = Number(e.target.value); updateImageTransform();
  });
  document.getElementById("betaImageY")?.addEventListener("input", e => {
    adjust.y = Number(e.target.value); updateImageTransform();
  });
  updateImageTransform();

  // OCR: procesa la fotografía cargada e intenta extraer campos de la constancia.
  const ocrButton = document.getElementById("betaReadImage");
  const ocrStatus = document.getElementById("betaOcrStatus");
  const ocrProgress = document.getElementById("betaOcrProgress");
  const ocrBar = document.getElementById("betaOcrProgressBar");
  const setOcrStatus = (message, type="") => {
    ocrStatus.textContent = message;
    ocrStatus.className = `beta-ocr-status ${type}`;
  };
  const normalizeOcr = text => text
    .replace(/[|]/g,"I")
    .replace(/\s+/g," ")
    .trim();
  const captureAfter = (text, label, stopLabels) => {
    const lines = text.split(/\n+/).map(normalizeOcr).filter(Boolean);
    const labelRx = new RegExp(label,"i");
    const stopRx = new RegExp(stopLabels,"i");
    for (let i=0;i<lines.length;i++) {
      if (labelRx.test(lines[i])) {
        let value = lines[i].replace(labelRx,"").replace(/^[:.\s-]+/,"").trim();
        if (value.length < 2 && lines[i+1] && !stopRx.test(lines[i+1])) value = lines[i+1];
        if (value.length > 1 && !stopRx.test(value)) return value.replace(/[_|]+/g," ").trim();
      }
    }
    return "";
  };
  const fillIfFound = (id, value) => {
    const input = document.getElementById(id);
    if (!input || !value) return false;
    input.value = value.slice(0, input.maxLength > 0 ? input.maxLength : 200);
    input.dispatchEvent(new Event("input",{bubbles:true}));
    return true;
  };
  function extractConstanciaData(raw) {
    const text = raw.replace(/\r/g,"\n");
    const flat = normalizeOcr(text);
    const found = {};
    // Texto junto a las etiquetas; la escritura manuscrita puede aparecer en líneas separadas.
    found.betaName = captureAfter(text, String.raw`NOMBRE\s*:?\s*`, String.raw`N[°ºO]\s*AFILIACI[ÓO]N|EMPRESA|FECHA|HORA|MOTIVO`);
    found.betaCompany = captureAfter(text, String.raw`EMPRESA\s*:?\s*`, String.raw`HORA|MOTIVO|NOMBRE|FECHA`);
    found.betaReason = captureAfter(text, String.raw`MOTIVO\s*:?\s*`, String.raw`NOMBRE\s*DEL\s*RESPONSABLE|FIRMA|SELLO`);
    found.betaResponsible = captureAfter(text, String.raw`NOMBRE\s*DEL\s*RESPONSABLE\s*:?\s*`, String.raw`FIRMA|SELLO|NOTA`);
    const affiliationLabel = flat.match(/AFILIACI[ÓO]N[^0-9]{0,35}([0-9][0-9\s-]{6,18}[0-9])/i);
    if (affiliationLabel) found.betaAffiliation = affiliationLabel[1].replace(/\D/g,"").slice(0,10);
    else {
      const numberRuns = [...flat.matchAll(/\b\d[\d\s-]{7,12}\b/g)].map(m=>m[0].replace(/\D/g,""));
      if (numberRuns.length) found.betaAffiliation = numberRuns.sort((a,b)=>b.length-a.length)[0].slice(0,10);
    }
    const dateMatch = flat.match(/\b(0?[1-9]|[12]\d|3[01])[\s./-]+(0?[1-9]|1[0-2])[\s./-]+(20\d{2})\b/);
    if (dateMatch) found.betaDate = `${dateMatch[3]}-${String(dateMatch[2]).padStart(2,"0")}-${String(dateMatch[1]).padStart(2,"0")}`;
    const timeMatches = [...flat.matchAll(/\b(0?[1-9]|1[0-2])[:.]([0-5]\d)\s*(a\.?\s*m\.?|p\.?\s*m\.?)\b/gi)];
    if (timeMatches[0]) {
      let h=Number(timeMatches[0][1])%12;
      if (/p/i.test(timeMatches[0][3])) h+=12;
      found.betaEntry=`${String(h).padStart(2,"0")}:${timeMatches[0][2]}`;
    }
    if (timeMatches[1]) {
      let h=Number(timeMatches[1][1])%12;
      if (/p/i.test(timeMatches[1][3])) h+=12;
      found.betaExit=`${String(h).padStart(2,"0")}:${timeMatches[1][2]}`;
    }
    return found;
  }
  ocrButton?.addEventListener("click", async () => {
    if (!image.complete || !image.naturalWidth) {
      setOcrStatus("Primero sube una fotografía válida del formulario.","error"); return;
    }
    if (!window.Tesseract?.recognize) {
      setOcrStatus("No se pudo cargar el motor de lectura. Revisa tu conexión a internet y vuelve a intentar.","error"); return;
    }
    ocrButton.disabled = true;
    ocrButton.textContent = "Analizando fotografía…";
    ocrProgress.classList.remove("hidden");
    ocrBar.style.width="0%";
    setOcrStatus("Preparando imagen. El análisis puede tardar unos segundos…");
    try {
      // Aplica rotación, zoom y encuadre antes de enviar la imagen al motor OCR.
      const source = document.createElement("canvas");
      const swap = Math.abs(adjust.rotation % 180) === 90;
      source.width = swap ? image.naturalHeight : image.naturalWidth;
      source.height = swap ? image.naturalWidth : image.naturalHeight;
      const c = source.getContext("2d");
      c.translate(source.width/2 + source.width*adjust.x/100, source.height/2 + source.height*adjust.y/100);
      c.rotate(adjust.rotation*Math.PI/180);
      c.scale(adjust.zoom,adjust.zoom);
      c.drawImage(image,-image.naturalWidth/2,-image.naturalHeight/2,image.naturalWidth,image.naturalHeight);
      const result = await window.Tesseract.recognize(source,"spa+eng",{
        logger: info => {
          if (info.status === "recognizing text" && typeof info.progress === "number") {
            ocrBar.style.width = `${Math.round(info.progress*100)}%`;
            setOcrStatus(`Leyendo texto de la fotografía… ${Math.round(info.progress*100)}%`);
          } else if (info.status) setOcrStatus("Reconociendo letras y números…");
        }
      });
      const detected = extractConstanciaData(result.data?.text || "");
      const labels = {
        betaName:"nombre", betaAffiliation:"afiliación", betaDate:"fecha",
        betaCompany:"empresa", betaEntry:"hora de entrada", betaExit:"hora de salida",
        betaReason:"motivo", betaResponsible:"responsable"
      };
      const filled = Object.entries(detected).filter(([id,value])=>fillIfFound(id,value)).map(([id])=>labels[id]);
      render();
      if (filled.length) {
        setOcrStatus(`Lectura terminada. Se completaron ${filled.length} campo(s): ${filled.join(", ")}. Revisa cada dato; los manuscritos pueden necesitar corrección.`,"success");
      } else {
        setOcrStatus("La imagen se analizó, pero no se pudieron identificar datos con suficiente claridad. Prueba con una foto más nítida, derecha y bien iluminada, o completa los campos manualmente.","error");
      }
    } catch (error) {
      console.error("[BETA OCR]",error);
      setOcrStatus("No se pudo analizar la imagen. Comprueba tu conexión y prueba con una fotografía JPG o PNG más clara.","error");
    } finally {
      ocrButton.disabled=false;
      ocrButton.textContent="✦ Leer datos de esta imagen";
      setTimeout(()=>ocrProgress.classList.add("hidden"),1200);
    }
  });

  const values = () => Object.fromEntries(fields.map(id => [id, document.getElementById(id)?.value || ""]));
  const formatDate = value => {
    if (!value) return "";
    const [y,m,d] = value.split("-");
    return `${d}/${m}/${y}`;
  };
  const formatTime = value => {
    if (!value) return "";
    const [h,m] = value.split(":");
    const hour = Number(h) % 12 || 12;
    return `${String(hour).padStart(2,"0")}:${m} ${Number(h) >= 12 ? "PM" : "AM"}`;
  };
  const displayValue = id => {
    const v = document.getElementById(id)?.value || "";
    if (id === "betaDate") return formatDate(v);
    if (id === "betaEntry" || id === "betaExit") return formatTime(v);
    return v.trim();
  };
  function render() {
    fields.forEach(id => {
      const node = preview.querySelector(`[data-field="${id}"]`);
      if (node) node.textContent = displayValue(id);
    });
  }
  fields.forEach(id => document.getElementById(id)?.addEventListener("input", render));
  document.getElementById("betaDate").value = new Date(Date.now() - new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
  render();

  document.getElementById("betaTemplateUpload")?.addEventListener("change", event => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast("Selecciona un archivo de imagen válido.", "warning");
      event.target.value = "";
      return;
    }
    if (customTemplateUrl) URL.revokeObjectURL(customTemplateUrl);
    customTemplateUrl = URL.createObjectURL(file);
    image.src = customTemplateUrl;
    document.getElementById("betaTemplateName").textContent = file.name;
  });
  document.getElementById("betaResetTemplate")?.addEventListener("click", () => {
    if (customTemplateUrl) URL.revokeObjectURL(customTemplateUrl);
    customTemplateUrl = null;
    image.src = templateDefault;
    resetImageAdjustments();
    document.getElementById("betaTemplateUpload").value = "";
    document.getElementById("betaTemplateName").textContent = "Plantilla ISSS cargada";
  });
  document.getElementById("betaClear")?.addEventListener("click", () => {
    fields.forEach(id => document.getElementById(id).value = "");
    render();
    document.getElementById("betaMessage").textContent = "Campos limpiados.";
  });

  function checkRequired() {
    const missing = fields.filter(id => !document.getElementById(id).value.trim());
    if (missing.length) {
      document.getElementById(missing[0]).focus();
      document.getElementById("betaMessage").textContent = "Completa todos los campos obligatorios antes de continuar.";
      document.getElementById("betaMessage").className = "message error";
      return false;
    }
    document.getElementById("betaMessage").className = "message";
    return true;
  }
  document.getElementById("betaPrint")?.addEventListener("click", () => {
    if (!checkRequired()) return;
    const printWindow = window.open("", "_blank");
    if (!printWindow) {
      toast("Permite las ventanas emergentes para imprimir.", "warning");
      return;
    }
    const data = values();
    const escHtml = str => String(str).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
    const coords = {
      betaName:[14.8,26.4], betaAffiliation:[20.0,34.8], betaDate:[68.5,34.8],
      betaCompany:[15.8,48.1], betaEntry:[24.8,57.0], betaExit:[68.2,57.0],
      betaReason:[13.8,64.8], betaResponsible:[32.8,74.0]
    };
    const spans = fields.map(id => {
      const v = id==="betaDate" ? formatDate(data[id]) : (id==="betaEntry"||id==="betaExit" ? formatTime(data[id]) : data[id]);
      const [x,y] = coords[id];
      return `<span style="left:${x}%;top:${y}%">${escHtml(v)}</span>`;
    }).join("");
    const src = image.src;
    printWindow.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Constancia de permanencia</title><style>
      @page{size:landscape;margin:0}*{box-sizing:border-box}html,body{margin:0;padding:0;width:100%;height:100%}
      .sheet{position:relative;width:100vw;height:100vh;display:flex;align-items:center;justify-content:center}
      .paper{position:relative;width:min(100vw,calc(100vh * 2.084));aspect-ratio:1280/614}
      img{width:100%;height:100%;display:block;object-fit:fill;transform-origin:center center;transform:translate(${adjust.x}%,${adjust.y}%) rotate(${adjust.rotation}deg) scale(${adjust.zoom})}.paper span{position:absolute;transform:translateY(-50%);font:600 1.35vw Arial,sans-serif;color:#111;white-space:nowrap;max-width:50%;overflow:hidden}
      @media print{.paper{width:100vw}.paper span{font-size:1.35vw}}
    </style></head><body><div class="sheet"><div class="paper"><img src="${src}">${spans}</div></div><script>window.onload=()=>{setTimeout(()=>window.print(),350)};<\/script></body></html>`);
    printWindow.document.close();
  });

  document.getElementById("betaDownload")?.addEventListener("click", async () => {
    if (!checkRequired()) return;
    try {
      const data = values();
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.src = image.src;
      await new Promise((resolve,reject) => { img.onload=resolve; img.onerror=reject; });
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth || 1280;
      canvas.height = img.naturalHeight || 614;
      const ctx = canvas.getContext("2d");
      ctx.save();
      ctx.translate(canvas.width/2 + canvas.width*adjust.x/100, canvas.height/2 + canvas.height*adjust.y/100);
      ctx.rotate(adjust.rotation*Math.PI/180);
      ctx.scale(adjust.zoom, adjust.zoom);
      ctx.drawImage(img,-canvas.width/2,-canvas.height/2,canvas.width,canvas.height);
      ctx.restore();
      const coords = {
        betaName:[.148,.264], betaAffiliation:[.20,.348], betaDate:[.685,.348],
        betaCompany:[.158,.481], betaEntry:[.248,.570], betaExit:[.682,.570],
        betaReason:[.138,.648], betaResponsible:[.328,.740]
      };
      const size = Math.max(15,canvas.width*.0135);
      ctx.font = `600 ${size}px Arial`;
      ctx.fillStyle="#111";
      fields.forEach(id => {
        const val = displayValue(id);
        const [x,y] = coords[id];
        ctx.fillText(val,canvas.width*x,canvas.height*y,{maxWidth:canvas.width*.58});
      });
      const link=document.createElement("a");
      link.download=`constancia-${(data.betaAffiliation||"ISSS").replace(/\W/g,"")}.png`;
      link.href=canvas.toDataURL("image/png");
      link.click();
      document.getElementById("betaMessage").textContent="Imagen descargada. Revisa el tamaño y la alineación antes de usarla.";
    } catch(error) {
      console.error("[BETA CONSTANCIA]",error);
      toast("No se pudo generar la imagen. Prueba con una imagen JPG o PNG.", "error");
    }
  });
})();
