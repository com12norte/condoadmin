import nodeCrypto from "node:crypto";

const SITE_URL = "https://condoadmin-rouge.vercel.app";
// Clave para que api/send-email acepte el envío (se deriva de la clave privada; igual en todos los api/)
const CLAVE_INTERNA = nodeCrypto.createHash("sha256").update("send-email|" + String(process.env.FIREBASE_PRIVATE_KEY || "")).digest("hex");
const PROJECT_ID = process.env.FIREBASE_PROJECT_ID;
const CLIENT_EMAIL = process.env.FIREBASE_CLIENT_EMAIL;
// La clave se reconstruye en formato estándar: tolera comillas, "\n" escritos como texto,
// saltos de línea de Windows o la clave pegada en una sola línea.
const PRIVATE_KEY = (() => {
  const raw = String(process.env.FIREBASE_PRIVATE_KEY || "").replace(/\\n/g, "\n");
  const m = /-----BEGIN PRIVATE KEY-----([\s\S]*?)-----END PRIVATE KEY-----/.exec(raw);
  if (!m) return raw.trim();
  const b64 = m[1].replace(/\\[rn]/g, "").replace(/[^A-Za-z0-9+/=]/g, "");
  return "-----BEGIN PRIVATE KEY-----\n" + (b64.match(/.{1,64}/g) || []).join("\n") + "\n-----END PRIVATE KEY-----\n";
})();
const FS = () => `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

// ── Token de acceso a Firestore con la cuenta de servicio ───────────────────
async function getAccessToken() {
  const now = Math.floor(Date.now() / 1000);
  const enc = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const sigInput = enc({ alg: "RS256", typ: "JWT" }) + "." + enc({
    iss: CLIENT_EMAIL, sub: CLIENT_EMAIL, aud: "https://oauth2.googleapis.com/token",
    iat: now, exp: now + 600, scope: "https://www.googleapis.com/auth/datastore",
  });
  const sig = nodeCrypto.createSign("RSA-SHA256").update(sigInput).sign(PRIVATE_KEY, "base64url");
  const resp = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: sigInput + "." + sig }),
  });
  const data = await resp.json();
  if (!data.access_token) throw new Error("No se obtuvo access_token: " + JSON.stringify(data));
  return data.access_token;
}

// ── Lectura de documentos Firestore (REST) ──────────────────────────────────
function fsVal(v) {
  if (!v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return parseInt(v.integerValue, 10);
  if ("doubleValue" in v) return v.doubleValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fsVal);
  if ("mapValue" in v) return fsObj(v.mapValue.fields);
  return null;
}
function fsObj(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = fsVal(v);
  return out;
}
// Documentos antiguos guardados como {id, data:{...}}: lo que hay en data es lo vigente
const aplanar = d => {
  if (!d || !d.data || typeof d.data !== "object" || Array.isArray(d.data)) return d;
  const { data, ...rest } = d;
  return { ...rest, ...data };
};
async function fsGetDoc(token, path) {
  const res = await fetch(`${FS()}/${path}`, { headers: { Authorization: "Bearer " + token } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Firestore GET ${path}: ${res.status} ${await res.text()}`);
  return fsObj((await res.json()).fields);
}

const sha = s => nodeCrypto.createHash("sha256").update(s).digest("hex");
const firmaSesion = (email, hasta) => nodeCrypto.createHmac("sha256", sha("sesion-residente|" + PRIVATE_KEY)).update(email + "|" + hasta).digest("base64url");
const sesionValida = (email, sesion) => {
  const [h, f] = String(sesion || "").split(".");
  const hasta = parseInt(h, 10);
  if (!hasta || hasta < Date.now() || !f) return false;
  const a = Buffer.from(firmaSesion(email, hasta)), b = Buffer.from(f);
  return a.length === b.length && nodeCrypto.timingSafeEqual(a, b);
};

let _certs = null, _certsHasta = 0;
async function verificarIdToken(idToken) {
  try {
    const [h, p, sig] = String(idToken || "").split(".");
    if (!h || !p || !sig) return null;
    const head = JSON.parse(Buffer.from(h, "base64url").toString());
    const pay = JSON.parse(Buffer.from(p, "base64url").toString());
    const ahora = Math.floor(Date.now() / 1000);
    if (head.alg !== "RS256" || pay.aud !== PROJECT_ID || pay.iss !== "https://securetoken.google.com/" + PROJECT_ID) return null;
    if (!(pay.exp > ahora) || !(pay.iat <= ahora + 300) || !pay.sub || !pay.email) return null;
    if (!_certs || Date.now() > _certsHasta) {
      const r = await fetch("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com");
      _certs = await r.json(); _certsHasta = Date.now() + 3600000;
    }
    const cert = _certs[head.kid];
    if (!cert) return null;
    const ok = nodeCrypto.createVerify("RSA-SHA256").update(h + "." + p).verify(cert, Buffer.from(sig, "base64url"));
    return ok ? String(pay.email).trim().toLowerCase() : null;
  } catch { return null; }
}

async function listarTodo(token, coleccion) {
  const out = []; let pageToken = "";
  do {
    const url = `${FS()}/${coleccion}?pageSize=300` + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "");
    const res = await fetch(url, { headers: { Authorization: "Bearer " + token } });
    if (!res.ok) throw new Error("Firestore " + coleccion + ": " + res.status + " " + (await res.text()));
    const json = await res.json();
    for (const d of json.documents || []) out.push({ ...aplanar(fsObj(d.fields)), _docId: d.name.split("/").pop() });
    pageToken = json.nextPageToken || "";
  } while (pageToken);
  return out;
}

function toFs(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === "string") return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  if (typeof v === "object") {
    const fields = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) fields[k] = toFs(x);
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}
function expandir(v) {
  if (typeof v === "string" && /^\s*[{[]/.test(v)) { try { return expandir(JSON.parse(v)); } catch { return v; } }
  if (Array.isArray(v)) return v.map(expandir);
  if (v && typeof v === "object") { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = expandir(x); return o; }
  return v;
}
// ══════════════ COBRANZA ══════════════
// Lista de unidades con deuda (cargada desde Excel por la administración), con un responsable que llama y registra cada gestión.
// Los datos personales viven solo en Firestore (colecciones cobranza y cobranza_cargas), nunca en el código.
const ADMIN_MAIL = "com12norte@gmail.com";
const ROLES_ADMIN = ["Administrador", "Administrador Edificio"];
const ROLES_STAFF = ["Administrador", "Administrador Edificio", "Comite", "Conserjeria"];
const txt = (v, n = 200) => String(v == null ? "" : v).trim().slice(0, n);
const correo = v => String(v || "").trim().toLowerCase();
const campo = (r, k) => (r && r[k] !== undefined ? r[k] : r && r.datos && r.datos[k] !== undefined ? r.datos[k] : undefined);
const hoyCl = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Santiago" });
const num = v => { const n = Number(String(v == null ? "" : v).replace(/[^0-9,-]/g, "").replace(",", ".")); return isFinite(n) ? Math.round(n) : 0; };
const RESULTADOS = { no_contesta: "No contesta", equivocado: "Número equivocado", compromiso: "Compromiso de pago", pagado: "Pagó", repactar: "Pide repactar", otro: "Otro", mensaje: "Mensaje enviado" };
const ESTADO_DE = { no_contesta: "contactar", equivocado: "equivocado", compromiso: "compromiso", pagado: "pagado", repactar: "repactar", otro: "contactado", mensaje: "contactado" };

function claveUnidad(dir, depto) {
  const nums = String(dir || "").match(/\d{3,4}/g);
  const t = nums ? nums[nums.length - 1] : "";
  let d = String(depto || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const m = d.match(/^(\d)([A-Z])$/); if (m) d = m[2] + m[1];
  return t && d ? t + "-" + d : "";
}
// "1052 C3", "1052-21", "C3" + torre aparte… → clave "1052-C3"
function claveDeFila(unidad, torre) {
  const u = String(unidad || "").trim();
  const nums = u.match(/\d{3,4}/g);
  const t = torre ? String(torre) : nums ? nums[0] : "";
  const resto = u.replace(t, "").replace(/\b(depto|dpto|departamento|torre|block|edificio|unidad)\b\.?/gi, " ").replace(/[N][°º]/gi, " ").replace(/[\s\-\/·,.]+/g, " ").trim();
  return claveUnidad(t, resto || u) || u.toUpperCase();
}
async function rolDe(token, email) {
  const r = await fsGetDoc(token, "roles/" + encodeURIComponent(email));
  return r && r.active !== false ? r.rol || "" : "";
}
async function fsSet(token, path, obj, campos) {
  const mask = campos ? "?" + campos.map(c => "updateMask.fieldPaths=" + encodeURIComponent(c)).join("&") : "";
  const r = await fetch(`${FS()}/${path}${mask}`, { method: "PATCH", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ fields: toFs(obj).mapValue.fields }) });
  if (!r.ok) throw new Error("Firestore " + path + ": " + r.status + " " + (await r.text()));
}
// Escribe muchos documentos en pocas llamadas (para listas de cientos de unidades)
async function fsCommit(token, docs) {
  const base = `projects/${PROJECT_ID}/databases/(default)/documents/`;
  for (let i = 0; i < docs.length; i += 200) {
    const writes = docs.slice(i, i + 200).map(([path, obj, campos]) => ({ update: { name: base + path, fields: toFs(obj).mapValue.fields }, ...(campos ? { updateMask: { fieldPaths: campos } } : {}) }));
    const r = await fetch(`https://firestore.googleapis.com/v1/${base}../documents:commit`.replace("documents/../documents:commit", "documents:commit"), { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ writes }) });
    if (!r.ok) throw new Error("Firestore commit: " + r.status + " " + (await r.text()));
  }
}
async function enviarCorreo(to, subject, body) {
  try { const r = await fetch(`${SITE_URL}/api/send-email`, { method: "POST", headers: { "x-clave-interna": CLAVE_INTERNA, "Content-Type": "application/json" }, body: JSON.stringify({ to, subject, body }) }); return r.ok; } catch { return false; }
}
// Teléfono y correo desde el Registro de Copropietarios, por unidad
function contactosRegistro(lista) {
  const m = {};
  for (const r of lista) {
    const k = claveUnidad(r.direccion, r.depto); if (!k) continue;
    const d = expandir(r.datos) || {}, o = expandir(r.ocupante) || {};
    const fono = txt(campo(r, "prop_tel") || campo(r, "prop_fono") || d.res_tel || o.telefono || "", 30);
    const mail = correo(campo(r, "prop_mail") || d.res_mail || o.correo || "");
    const nombre = txt(campo(r, "prop_nombre") || d.res_nombre || "", 100);
    m[k] = { telefono: fono, correo: mail, nombre };
  }
  return m;
}
// Estado efectivo: un compromiso con fecha vencida pasa a "incumplido"
function conEstado(x, hoy) {
  if (x.estado === "compromiso" && x.compromiso && x.compromiso.fecha && x.compromiso.fecha < hoy) return { ...x, estado: "incumplido" };
  return x;
}
const sinDocId = x => { delete x._docId; return x; };

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Método no permitido" });
    if (!PROJECT_ID || !CLIENT_EMAIL || !PRIVATE_KEY) throw new Error("Faltan variables FIREBASE_*");
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const accion = String(body.accion || "");
    const email = await verificarIdToken(body.idToken);
    if (!email) return res.status(401).json({ ok: false, error: "Tu sesión venció. Vuelve a iniciar sesión." });
    const token = await getAccessToken();
    const rol = await rolDe(token, email);
    const admin = ROLES_ADMIN.includes(rol);
    if (!admin && !ROLES_STAFF.includes(rol)) return res.status(403).json({ ok: false, error: "No tienes acceso a Cobranza." });
    const hoy = hoyCl(), ahora = new Date().toISOString();

    // Lista: la administración ve todo; los demás, solo las unidades a su cargo
    if (accion === "listar") {
      const cargas = (await listarTodo(token, "cobranza_cargas")).map(sinDocId).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
      const cargaId = txt(body.cargaId, 80) || (cargas[0] && cargas[0].id) || "";
      const items = (await listarTodo(token, "cobranza")).map(sinDocId).filter(x => x.cargaId === cargaId && (admin || x.responsable === email)).map(x => conEstado(x, hoy));
      return res.status(200).json({ ok: true, admin, email, cargas: admin ? cargas : cargas.filter(c => c.id === cargaId), cargaId, items, hoy });
    }
    if (accion === "usuarios") {
      if (!admin) return res.status(403).json({ ok: false, error: "Solo la administración." });
      const us = (await listarTodo(token, "roles")).filter(r => r.active !== false && ROLES_STAFF.includes(r.rol)).map(r => ({ email: r._docId ? decodeURIComponent(r._docId) : r.email, rol: r.rol, nombre: r.nombre || r.name || "" })).filter(u => u.email && u.email.includes("@"));
      return res.status(200).json({ ok: true, usuarios: us });
    }

    // Cargar una lista nueva (desde Excel) con su responsable
    if (accion === "cargar") {
      if (!admin) return res.status(403).json({ ok: false, error: "Solo la administración puede cargar listas." });
      const responsable = correo(body.responsable);
      if (!responsable.includes("@")) return res.status(400).json({ ok: false, error: "Elige el responsable de la cobranza." });
      const filas = (Array.isArray(body.filas) ? body.filas : []).slice(0, 400).map(f => ({ unidad: txt(f.unidad, 40), torre: txt(f.torre, 10), nombre: txt(f.nombre, 120), telefono: txt(f.telefono, 40), correo: correo(f.correo).slice(0, 120), monto: num(f.monto), meses: num(f.meses) })).filter(f => f.unidad);
      if (!filas.length) return res.status(400).json({ ok: false, error: "La lista no tiene unidades." });
      const reg = contactosRegistro(await listarTodo(token, "copropietarios"));
      const cargas = (await listarTodo(token, "cobranza_cargas")).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
      const anterior = cargas[0] || null;
      const previos = anterior ? (await listarTodo(token, "cobranza")).filter(x => x.cargaId === anterior.id) : [];
      const prevPorClave = {}; for (const x of previos) prevPorClave[x.clave] = x;
      const cid = "C" + Date.now().toString(36).toUpperCase();
      let total = 0, completados = 0, nuevos = 0, siguen = 0;
      const vistos = {}, escrituras = [];
      for (const f of filas) {
        const clave = claveDeFila(f.unidad, f.torre);
        if (vistos[clave]) continue; vistos[clave] = 1;
        const r = reg[clave] || {};
        if ((!f.telefono && r.telefono) || (!f.correo && r.correo)) completados++;
        const prev = prevPorClave[clave];
        prev ? siguen++ : nuevos++;
        total += f.monto;
        const id = cid + "_" + clave.replace(/[^A-Z0-9-]/gi, "");
        escrituras.push(["cobranza/" + id, { id, cargaId: cid, clave, unidad: (f.torre && !f.unidad.includes(f.torre) ? f.torre + " " : "") + f.unidad, nombre: f.nombre || r.nombre || "", telefono: f.telefono || r.telefono || "", correo: f.correo || r.correo || "",
          monto: f.monto, meses: f.meses, responsable, estado: "contactar", proximo: hoy, compromiso: null, origen: prev ? "sigue" : "nuevo", montoAnterior: prev ? prev.monto || 0 : null,
          gestiones: prev && prev.gestiones ? prev.gestiones.slice(-10) : [], creado: ahora }]);
      }
      // Los que estaban en la lista anterior y ya no aparecen: probablemente pagaron
      let salieron = 0;
      for (const x of previos) if (!vistos[x.clave]) {
        salieron++;
        const g = (x.gestiones || []).concat([{ fecha: ahora, por: email, resultado: "salio", nota: "Ya no aparece en la lista de " + txt(body.nombre, 60) + " (probablemente pagó)" }]);
        escrituras.push(["cobranza/" + x.id, { estado: "pagado", gestiones: g }, ["estado", "gestiones"]]);
      }
      await fsCommit(token, escrituras);
      const carga = { id: cid, nombre: txt(body.nombre, 80) || "Cobranza " + hoy, fecha: ahora, por: email, responsable, unidades: Object.keys(vistos).length, total, nuevos, siguen, salieron, anterior: anterior ? anterior.id : null };
      await fsSet(token, "cobranza_cargas/" + cid, carga);
      if (responsable !== email) await enviarCorreo(responsable, "[Edificio 12 Norte] Te asignaron la cobranza: " + carga.nombre,
        "Hola:\n\nSe cargó la lista \"" + carga.nombre + "\" con " + carga.unidades + " unidades para llamar y hacer seguimiento.\n\nEntra a CondoAdmin (Acceso Personal) → Cobranza: " + SITE_URL + "/?ir=cobranza\n\n— Administración, Comunidad Edificio 12 Norte");
      return res.status(200).json({ ok: true, carga, completados });
    }

    // Registrar una llamada, mensaje o resultado
    if (accion === "gestion") {
      const x = await fsGetDoc(token, "cobranza/" + txt(body.id, 80));
      if (!x) return res.status(404).json({ ok: false, error: "Unidad no encontrada" });
      if (!admin && x.responsable !== email) return res.status(403).json({ ok: false, error: "Esta unidad está asignada a otra persona." });
      const resultado = RESULTADOS[body.resultado] ? body.resultado : "";
      if (!resultado) return res.status(400).json({ ok: false, error: "Indica el resultado." });
      const g = { fecha: ahora, por: email, resultado, nota: txt(body.nota, 800) };
      const cambios = { estado: ESTADO_DE[resultado], ultimaGestion: ahora };
      if (resultado === "compromiso") {
        const f = txt(body.compromisoFecha, 10), m = num(body.compromisoMonto);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) return res.status(400).json({ ok: false, error: "Indica la fecha comprometida." });
        cambios.compromiso = { fecha: f, monto: m || x.monto, registrado: ahora }; g.compromisoFecha = f; g.compromisoMonto = cambios.compromiso.monto;
        cambios.proximo = f;
      } else cambios.proximo = /^\d{4}-\d{2}-\d{2}$/.test(txt(body.proximo, 10)) ? txt(body.proximo, 10) : resultado === "pagado" || resultado === "equivocado" ? "" : x.proximo;
      if (resultado === "pagado") cambios.compromiso = x.compromiso || null;
      cambios.gestiones = (x.gestiones || []).concat([g]).slice(-60);
      await fsSet(token, "cobranza/" + x.id, cambios, Object.keys(cambios));
      return res.status(200).json({ ok: true });
    }
    // Corregir datos de contacto o monto
    if (accion === "editar") {
      const x = await fsGetDoc(token, "cobranza/" + txt(body.id, 80));
      if (!x) return res.status(404).json({ ok: false, error: "Unidad no encontrada" });
      if (!admin && x.responsable !== email) return res.status(403).json({ ok: false, error: "Esta unidad está asignada a otra persona." });
      const c = {}; if (body.telefono !== undefined) c.telefono = txt(body.telefono, 40); if (body.correo !== undefined) c.correo = correo(body.correo).slice(0, 120); if (body.nombre !== undefined) c.nombre = txt(body.nombre, 120);
      if (admin && body.monto !== undefined) c.monto = num(body.monto);
      if (!Object.keys(c).length) return res.status(400).json({ ok: false, error: "Nada que cambiar" });
      await fsSet(token, "cobranza/" + x.id, c, Object.keys(c));
      return res.status(200).json({ ok: true });
    }
    if (accion === "reasignar") {
      if (!admin) return res.status(403).json({ ok: false, error: "Solo la administración." });
      const responsable = correo(body.responsable); if (!responsable.includes("@")) return res.status(400).json({ ok: false, error: "Elige el responsable." });
      const ids = (Array.isArray(body.ids) ? body.ids : []).slice(0, 400);
      await fsCommit(token, ids.map(id => ["cobranza/" + txt(id, 80), { responsable }, ["responsable"]]));
      return res.status(200).json({ ok: true, n: ids.length });
    }
    // Resumen para el Inicio: cuántas gestiones tocan hoy
    if (accion === "pendientes_hoy") {
      const cargas = (await listarTodo(token, "cobranza_cargas")).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
      if (!cargas[0]) return res.status(200).json({ ok: true, hoy: 0, incumplidos: 0 });
      const mios = (await listarTodo(token, "cobranza")).filter(x => x.cargaId === cargas[0].id && x.responsable === email).map(x => conEstado(x, hoy));
      return res.status(200).json({ ok: true, hoy: mios.filter(x => !["pagado", "equivocado"].includes(x.estado) && x.proximo && x.proximo <= hoy).length, incumplidos: mios.filter(x => x.estado === "incumplido").length });
    }
    return res.status(400).json({ ok: false, error: "Acción no reconocida" });
  } catch (e) {
    console.error("cobranza:", e);
    return res.status(500).json({ ok: false, error: "Error interno: " + e.message });
  }
}
