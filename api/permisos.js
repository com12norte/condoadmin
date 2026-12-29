import nodeCrypto from "node:crypto";
import { clavesVapid, guardarSuscripcion, enviarPush, ROLES_ADMIN as ROLES_PUSH_ADMIN } from "./_push.js";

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
// ¿Algún texto dentro del documento es exactamente este correo?

// ---------------------------------------------------------------------------
// api/permisos.js — Permisos y formularios (mudanzas; arreglos, modificaciones u obras)
//
// Residente (correo confirmado con código: email + sesion de api/residente-codigo):
//   POST {accion:"unidades", email, sesion}            -> unidades del registro en que figura su correo
//   POST {accion:"crear", email, sesion, tipo, ...}     -> ingresa la solicitud; el servidor cruza con el Registro
//   POST {accion:"mis_permisos", email, sesion}        -> sus solicitudes
// Administración (idToken de CondoAdmin; rol en roles/{correo}):
//   POST {accion:"listar", idToken}                    -> todas (conserjería: solo autorizadas de hoy)
//   POST {accion:"archivo", idToken, fid}              -> un archivo adjunto
//   POST {accion:"actualizar", idToken, id, estado?, motivo?, inspeccion?, archivos?}
// Propietario (enlace del correo):  GET ?confirmar=<id>.<firma>  -> confirma la solicitud del arrendatario
// Los datos personales quedan solo en Firestore (permisos, permisos_archivos).
// ---------------------------------------------------------------------------

const ADMIN_MAIL = "com12norte@gmail.com";
const ROLES_ADMIN = ["Administrador", "Administrador Edificio"];
const TIPOS = { mudanza: "Mudanza", obra: "Arreglo, modificación u obra", servicio: "Instalación de servicios" };
const SERVICIOS = { telecom: "Telecomunicaciones (internet, TV, telefonía)", electricidad: "Electricidad (medidor, empalme, potencia, cargador)", agua: "Agua (medidor o remarcador)", gas: "Gas", otro: "Otro" };
const ESPACIOS = { medidores: "Sala de medidores", shaft: "Shaft o ductos", techo: "Techo o azotea", fachada: "Fachada o muros exteriores", estacionamiento: "Estacionamiento", pasillos: "Pasillos y escaleras" };
const siNo = v => v === "si" ? "Sí" : v === "no" ? "No" : "—";
const etiquetas = (arr, mapa) => (Array.isArray(arr) ? arr : []).map(k => mapa[k] || k).join(", ");
// Un archivo grande (PDF de hasta ~2,5 MB) se guarda en varias partes de 900 KB, porque cada documento de Firestore admite 1 MB
const MAX_ARCH = 8, MAX_B64 = 3500000, MAX_TOTAL = 4200000, PARTE = 900000;

const campo = (r, k) => (r && r[k] !== undefined ? r[k] : r && r.datos && r.datos[k] !== undefined ? r.datos[k] : undefined);
const txt = (v, n = 200) => String(v == null ? "" : v).trim().slice(0, n);
const rutLimpio = v => String(v || "").toUpperCase().replace(/[^0-9K]/g, "").replace(/^0+/, "");
const correo = v => String(v || "").trim().toLowerCase();
// Torres vecinas: al autorizar un trabajo se avisa a la torre de la unidad y a su vecina
const TORRES_PAR = { "1061": "1081", "1081": "1061", "1052": "1054", "1054": "1052", "1036": "1038", "1038": "1036", "1060": "1080", "1080": "1060" };
const torreDe = dir => { const n = String(dir || "").match(/\d{3,4}/g); return n ? n[n.length - 1] : ""; };
function correosTorres(lista, torres) {
  const s = new Set();
  for (const r of lista) {
    if (!torres.includes(torreDe(r.direccion))) continue;
    const d = expandir(r.datos) || {}, o = expandir(r.ocupante) || {};
    let cs = expandir(r.contactos) || []; if (!Array.isArray(cs)) cs = [];
    [campo(r, "prop_mail"), d.res_mail, o.correo, ...cs.map(c => c && c.correo)].map(correo).filter(m => /^\S+@\S+\.\S+$/.test(m)).forEach(m => s.add(m));
  }
  return [...s];
}
async function avisarTorres(token, p) {
  const d = p.datos || {}, t = torreDe(p.direccion), serv = p.tipo === "servicio";
  const vecina = !serv || d.corte === "si" || (d.espacios || []).some(e => e === "fachada" || e === "techo");
  const torres = [t, vecina ? TORRES_PAR[t] : ""].filter(Boolean);
  if (!torres.length) return { torres, enviados: 0 };
  const mails = correosTorres(await listarTodo(token, "copropietarios"), torres);
  const asunto = serv ? "[Edificio 12 Norte] Ingreso de técnicos: instalación en " + p.direccion + " depto " + p.depto : "[Edificio 12 Norte] Aviso de trabajos en " + p.direccion + " depto " + p.depto;
  const cuerpo = serv ? "Estimados vecinos:\n\nLes informamos que la administración autorizó una instalación de servicios en la unidad " + p.direccion + " depto " + p.depto + ". Ingresará a la torre el siguiente personal:\n\n" +
    "Empresa: " + d.empresa + "\nServicio: " + etiquetas(d.servicios, SERVICIOS) + (d.detalle ? " (" + d.detalle + ")" : "") + "\nPersonal: " + d.tecnicos + (d.patente ? "\nVehículo: " + d.patente : "") +
    "\nDías: " + fechaCl(d.fechaInicio) + (d.fechaTermino && d.fechaTermino !== d.fechaInicio ? " al " + fechaCl(d.fechaTermino) : "") + "\nHorario: de " + d.horaDesde + " a " + d.horaHasta + " hrs" +
    (etiquetas(d.espacios, ESPACIOS) ? "\nEspacios comunes que usarán: " + etiquetas(d.espacios, ESPACIOS) : "") + (d.corte === "si" ? "\n\n⚠️ Puede haber un corte breve de servicio durante la instalación." : "") +
    "\n\nEl personal debe identificarse en conserjería. Si ven a alguien de la empresa fuera de ese horario o algún problema, avísennos a " + ADMIN_MAIL + ".\n\n— Administración y Comité, Comunidad Edificio 12 Norte" :
    "Estimados vecinos:\n\nLes informamos que la administración autorizó trabajos en la unidad " + p.direccion + " depto " + p.depto + ".\n\n" +
    "Trabajo: " + (txt(d.descripcion, 300) || TIPOS[p.tipo]) + "\nFechas: " + (d.fechaInicio ? fechaCl(d.fechaInicio) : "—") + " al " + (d.fechaTermino ? fechaCl(d.fechaTermino) : "—") +
    "\n\n" + HORARIO_OBRA + "\n\nSi notan ruidos fuera de horario o materiales en escaleras o pasillos, avísennos a " + ADMIN_MAIL + ".\n\nGracias por su comprensión.\n— Administración y Comité, Comunidad Edificio 12 Norte";
  let enviados = 0;
  for (let i = 0; i < mails.length; i += 8) {
    const r = await Promise.all(mails.slice(i, i + 8).map(m => enviarCorreo(m, asunto, cuerpo).then(() => 1, () => 0)));
    enviados += r.reduce((a, b) => a + b, 0);
  }
  return { torres, enviados };
}
function claveUnidad(dir, depto) {
  const nums = String(dir || "").match(/\d{3,4}/g);
  const t = nums ? nums[nums.length - 1] : "";
  let d = String(depto || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const m = d.match(/^(\d)([A-Z])$/); if (m) d = m[2] + m[1];
  return t && d ? t + "-" + d : "";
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
async function enviarCorreo(to, subject, body) {
  try {
    const r = await fetch(`${SITE_URL}/api/send-email`, { method: "POST", headers: { "x-clave-interna": CLAVE_INTERNA, "Content-Type": "application/json" }, body: JSON.stringify({ to, subject, body }) });
    return r.ok;
  } catch { return false; }
}
// ── Declaración firmada: copia guardada y código de verificación ──
const DECL_TXT = {
  mudanza: "Me comprometo a realizar la mudanza un sábado entre las 08:30 y las 18:00 hrs, a que el camión no ingrese a los estacionamientos, a dejar una garantía de 3 UF para cubrir eventuales daños y, si es una salida, a presentar el salvoconducto. Declaro que asumo la responsabilidad total y económica por cualquier daño, rotura o deterioro que se cause a los bienes comunes (escaleras, descansos, pasillos, paredes, luminarias, puertas, portones, jardines, etc.) durante la mudanza, sea causado por mí, por los residentes o por el personal de la empresa de transporte; que respetaré el horario autorizado y las normas del Reglamento de Copropiedad; y que la administración podrá revisar los espacios comunes antes y después de la mudanza. Declaro conocer las multas que el Reglamento de Copropiedad establece para cada infracción, indicadas en este formulario, y acepto que se carguen al gasto común de la unidad.",
  obra: "Declaro que los trabajos ruidosos se realizarán solo de lunes a viernes de 09:00 a 13:00 y de 14:00 a 18:00 hrs y los sábados de 10:00 a 13:00 hrs, nunca domingos ni festivos; que se ejecutarán conforme a la normativa vigente y al Reglamento de Copropiedad; que no se intervendrán elementos estructurales ni bienes comunes sin autorización; que el ingreso y retiro de materiales, herramientas y escombros se hará protegiendo escaleras, descansos, pasillos, puertas y accesos, y que cualquier daño que se cause a los espacios comunes durante ese traslado será de mi cargo; que no dejaré materiales ni escombros, ni se trabajará, en los espacios comunes (escaleras, descansos, pasillos, salida de los departamentos, patios, estacionamientos ni ninguna otra zona común); que asumo la responsabilidad por los daños que se causen a los bienes comunes o a otras unidades; y que mantendré limpios los espacios comunes y retiraré los escombros por mi cuenta. Declaro conocer las multas que el Reglamento de Copropiedad establece para cada infracción, indicadas en este formulario, y acepto que se carguen al gasto común de la unidad.",
  servicio: "Declaro que la instalación se realizará solo de lunes a viernes de 09:00 a 13:00 y de 14:00 a 18:00 hrs y los sábados de 10:00 a 13:00 hrs, nunca domingos ni festivos; que el personal de la empresa se identificará en conserjería al ingresar y retirarse; que se usarán los ductos y canalizaciones existentes y no se perforarán la fachada, los muros ni las losas comunes sin autorización escrita de la administración; que no se intervendrán medidores, empalmes, cajas ni cables de otras unidades ni de los servicios comunes; que el cable nuevo quedará ordenado, fijado y rotulado con el número de la unidad, y que se retirará el cable o equipo antiguo que se reemplace; que no se cortará la luz, el agua ni otro servicio a otras unidades sin aviso previo autorizado; que se dejarán limpios los espacios comunes usados; y que asumo la responsabilidad por cualquier daño que el personal cause a los bienes comunes o a otras unidades. Declaro conocer las multas que el Reglamento de Copropiedad establece para cada infracción, indicadas en este formulario, y acepto que se carguen al gasto común de la unidad.",
};
const ESTADO_TXT = { recibida: "Recibida, en revisión", autorizada: "AUTORIZADA", rechazada: "RECHAZADA", terminada: "Terminada" };
const escH = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const fechaHoraCl = iso => { try { return new Date(iso).toLocaleString("es-CL", { timeZone: "America/Santiago", dateStyle: "long", timeStyle: "short" }); } catch (_) { return String(iso || ""); } };
// El código cambia si cambia la solicitud, el estado, la fecha de resolución o la firma: así se detecta una copia alterada
function codigoVerif(p) {
  const r = p.resolucion || {};
  const base = [p.id, p.solicitante && rutLimpio(p.solicitante.rut), p.tipo, p.direccion, p.depto, (p.acepta || {}).fecha, (p.acepta || {}).firmaSha || "", r.estado || p.estado, r.fecha || ""].join("|");
  return nodeCrypto.createHmac("sha256", sha("permiso-verif|" + PRIVATE_KEY)).update(base).digest("hex").slice(0, 12).toUpperCase().replace(/(.{4})(?=.)/g, "$1-");
}
const urlVerif = p => SITE_URL + "/api/permisos?verificar=" + encodeURIComponent(p.id) + "." + codigoVerif(p).replace(/-/g, "");
async function firmaDe(token, p) {
  const a = (p.archivos || []).filter(x => x.clase === "firma").pop();
  if (!a) return null;
  const d = await fsGetDoc(token, "permisos_archivos/" + encodeURIComponent(a.id));
  return d ? { mime: d.mime, b64: d.b64 } : null;
}
function documentoHTML(p, firma) {
  const d = p.datos || {}, s = p.solicitante || {}, r = p.resolucion || {};
  const texto = (p.acepta && p.acepta.textoDecl) || DECL_TXT[p.tipo] || "";
  const filas = [["Código", p.codigo], ["Trámite", TIPOS[p.tipo]], ["Unidad", p.direccion + " depto " + p.depto], ["Solicitante", s.nombre], ["RUT", s.rut], ["Correo", s.email], ["Teléfono", s.telefono], ["Relación con la unidad", s.rol]];
  if (p.tipo === "mudanza") filas.push(["Movimiento", d.movimiento], ["Fecha", fechaCl(d.fecha) + " · " + (d.horaDesde || "") + "–" + (d.horaHasta || "")], ["Empresa / vehículo", [d.empresa, d.vehiculo, d.patente].filter(Boolean).join(" · ")]);
  else if (p.tipo === "servicio") filas.push(["Servicio", etiquetas(d.servicios, SERVICIOS) + (d.detalle ? " · " + d.detalle : "")], ["Empresa", d.empresa + (d.orden ? " · orden " + d.orden : "")], ["Personal que ingresa", d.tecnicos], ["Vehículo", d.patente], ["Fechas y horario", fechaCl(d.fechaInicio) + " al " + fechaCl(d.fechaTermino) + " · " + d.horaDesde + "–" + d.horaHasta + " hrs"], ["Espacios comunes que usará", etiquetas(d.espacios, ESPACIOS) || "Ninguno"], ["Perforaciones", siNo(d.perforaciones)], ["Cable nuevo por espacios comunes", siNo(d.cableComun)], ["Retira instalación antigua", siNo(d.retiro)], ["Corte de servicio a otras unidades", siNo(d.corte)], ["Descripción", d.descripcion]);
  else filas.push(["Fechas", fechaCl(d.fechaInicio) + " al " + fechaCl(d.fechaTermino)], ["Ejecutor", d.ejecutor], ["Descripción", d.descripcion]);
  const conf = p.confirmacionDueno || {};
  if (conf.requerida) filas.push(["Confirmación del propietario", conf.estado === "confirmada" ? "Confirmada el " + fechaHoraCl(conf.fecha) : "Pendiente"]);
  const est = r.estado || p.estado;
  const color = est === "autorizada" ? "#067647" : est === "rechazada" ? "#B42318" : "#475467";
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Declaración ${escH(p.codigo)}</title>
<style>body{font-family:Arial,Helvetica,sans-serif;color:#101828;max-width:760px;margin:24px auto;padding:0 18px;font-size:14px;line-height:1.5}h1{font-size:20px;margin:0}h2{font-size:15px;margin:22px 0 8px;border-bottom:1px solid #D0D5DD;padding-bottom:4px}table{width:100%;border-collapse:collapse}td{padding:4px 6px;border-bottom:1px solid #EAECF0;vertical-align:top}td:first-child{color:#475467;width:38%}.sello{border:2px solid ${color};color:${color};border-radius:10px;padding:10px 14px;font-weight:700;margin-top:14px}.ver{background:#F2F4F7;border-radius:10px;padding:10px 14px;font-size:12px;margin-top:18px;word-break:break-all}.firma{border:1px solid #D0D5DD;border-radius:8px;max-width:320px;max-height:160px;background:#fff}.imp{margin:14px 0}@media print{.imp{display:none}body{margin:0}}</style></head><body>
<div class="imp"><button onclick="window.print()" style="padding:10px 16px;font-size:14px;border-radius:8px;border:1px solid #1E3A5F;background:#1E3A5F;color:#fff;cursor:pointer">Imprimir o guardar PDF</button></div>
<div style="color:#475467;font-size:12px;text-transform:uppercase;letter-spacing:.06em">Comunidad Edificio 12 Norte · Viña del Mar</div>
<h1>Declaración de responsabilidad · ${escH(TIPOS[p.tipo])}</h1>
<h2>Datos de la solicitud</h2><table>${filas.filter(f => f[1]).map(f => `<tr><td>${escH(f[0])}</td><td>${escH(f[1])}</td></tr>`).join("")}</table>
<h2>Declaración aceptada</h2><p>${escH(texto)}</p>
${p.acepta && p.acepta.textoDecl ? "" : `<p style="font-size:12px;color:#667085">Texto de la declaración vigente en CondoAdmin (la solicitud se firmó antes de que se guardara el texto exacto).</p>`}
<p><b>Horarios:</b> ${escH(p.tipo === "mudanza" ? HORARIO_MUDANZA : HORARIO_OBRA)}</p>
<p style="white-space:pre-line"><b>Multas:</b> ${escH(MULTAS_TXT[p.tipo])}\n${escH(AVISO_MULTA)}</p>
<h2>Firma</h2>
${firma ? `<img class="firma" alt="Firma de ${escH(s.nombre)}" src="data:${escH(firma.mime)};base64,${firma.b64}">` : "<p>(sin firma registrada)</p>"}
<p>${escH(s.nombre)} · RUT ${escH(s.rut)}<br>Aceptada y firmada el ${escH(fechaHoraCl(p.acepta && p.acepta.fecha))}</p>
<div class="sello">Estado: ${escH(ESTADO_TXT[est] || est)}${r.fecha ? " · " + escH(fechaHoraCl(r.fecha)) + " · por la Administración" : ""}${p.motivo ? "<br><span style=\"font-weight:400\">Comentario: " + escH(p.motivo) + "</span>" : ""}</div>
<div class="ver"><b>Código de verificación: ${codigoVerif(p)}</b><br>Para comprobar que este documento es auténtico y está vigente, abre:<br>${escH(urlVerif(p))}</div>
<p style="font-size:11px;color:#98A2B3;margin-top:16px">Documento generado por CondoAdmin el ${escH(fechaHoraCl(new Date().toISOString()))}.</p>
</body></html>`;
}
// Guarda una copia del documento (firmado o con su resolución) junto a los archivos de la solicitud
async function guardarDeclaracion(token, p, etapa) {
  const html = documentoHTML(p, await firmaDe(token, p));
  const fid = p.id + "-decl-" + Date.now().toString(36);
  const nombre = "Declaracion_" + p.codigo + "_" + etapa + ".html";
  await fsSet(token, "permisos_archivos/" + fid, { permisoId: p.id, nombre, mime: "text/html", clase: "declaracion", etapa, codigo: codigoVerif(p), b64: Buffer.from(html, "utf8").toString("base64") });
  return { id: fid, nombre, clase: "declaracion", mime: "text/html", etapa };
}
async function declaracionDe(token, p) {
  const a = (p.archivos || []).filter(x => x.clase === "declaracion").pop();
  if (a) { const d = await fsGetDoc(token, "permisos_archivos/" + encodeURIComponent(a.id)); if (d) return Buffer.from(d.b64, "base64").toString("utf8"); }
  return documentoHTML(p, await firmaDe(token, p));
}
// ── Infracciones y multas (actas) ──
const UTM_VALOR = 72802, UTM_MES = "diciembre de 2026";
const GRAVEDAD = { leve: ["Leve", 1], grave: ["Grave", 2], gravisima: ["Gravísima", 3], reincidencia: ["Reincidencia", 6] };
const pesos = n => "$" + Math.round(n).toLocaleString("es-CL");
function actaHTML(m, fotos) {
  const g = GRAVEDAD[m.gravedad] || ["", m.utm];
  const filas = [["Acta", m.id], ["Fecha", fechaHoraCl(m.fecha)], ["Unidad", m.direccion + " depto " + m.depto], ["Permiso relacionado", m.codigoPermiso || "—"], ["Responsable según la declaración", m.responsable || "—"], ["Infracción", m.falta], ["Gravedad", g[0]], ["Multa", m.utm + " UTM · " + pesos(m.pesos) + " (UTM de " + UTM_MES + ": " + pesos(UTM_VALOR) + ")"], ["Observaciones", m.nota], ["Registrada por", "Administración"]];
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Acta ${escH(m.id)}</title>
<style>body{font-family:Arial,Helvetica,sans-serif;color:#101828;max-width:760px;margin:24px auto;padding:0 18px;font-size:14px;line-height:1.5}h1{font-size:20px;margin:0}h2{font-size:15px;margin:22px 0 8px;border-bottom:1px solid #D0D5DD;padding-bottom:4px}table{width:100%;border-collapse:collapse}td{padding:4px 6px;border-bottom:1px solid #EAECF0;vertical-align:top}td:first-child{color:#475467;width:38%}.foto{max-width:100%;max-height:420px;border-radius:8px;margin:6px 0;border:1px solid #D0D5DD}.imp{margin:14px 0}@media print{.imp{display:none}}</style></head><body>
<div class="imp"><button onclick="window.print()" style="padding:10px 16px;font-size:14px;border-radius:8px;border:1px solid #B42318;background:#B42318;color:#fff;cursor:pointer">Imprimir o guardar PDF</button></div>
<div style="color:#475467;font-size:12px;text-transform:uppercase;letter-spacing:.06em">Comunidad Edificio 12 Norte · Viña del Mar</div>
<h1>Acta de infracción al Reglamento</h1>
<table>${filas.filter(f => f[1]).map(f => `<tr><td>${escH(f[0])}</td><td>${escH(f[1])}</td></tr>`).join("")}</table>
<h2>Fundamento</h2><p>${escH(m.declaracionTxt || "Reglamento de Copropiedad y Reglamento Interno de la Comunidad Edificio 12 Norte.")}</p>
<p>${escH(AVISO_MULTA)}</p>
${m.urlDeclaracion ? `<p>Declaración firmada por el responsable: ${escH(m.urlDeclaracion)}</p>` : ""}
${fotos && fotos.length ? "<h2>Evidencia</h2>" + fotos.map(f => `<img class="foto" alt="Evidencia" src="data:${escH(f.mime)};base64,${f.b64}">`).join("") : ""}
<p style="font-size:12px;color:#475467;margin-top:18px">El residente puede presentar sus descargos por escrito a com12norte@gmail.com dentro de 5 días hábiles desde la notificación.</p>
<p style="font-size:11px;color:#98A2B3">Documento generado por CondoAdmin el ${escH(fechaHoraCl(new Date().toISOString()))}.</p></body></html>`;
}
const firmaConf = id => nodeCrypto.createHmac("sha256", sha("permiso-dueno|" + PRIVATE_KEY)).update(String(id)).digest("base64url").slice(0, 32);
const fechaCl = iso => { const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[3] + "-" + m[2] + "-" + m[1] : ""; };
const hoyCl = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Santiago" }); // AAAA-MM-DD en hora de Chile (con horario de verano)
// Reglamento Interno: mudanzas solo sábado 08:30–18:00, una por día, avisadas con 7 días; obras ruidosas L–V 09–13 y 14–18, sáb 10–13
const HORARIO_OBRA = "Los trabajos ruidosos solo se pueden realizar de lunes a viernes de 09:00 a 13:00 y de 14:00 a 18:00 hrs, y los sábados de 10:00 a 13:00 hrs. Los domingos y festivos no están permitidos. No se pueden dejar materiales ni escombros, ni trabajar, en los espacios comunes: escaleras, descansos, pasillos, salida de los departamentos, patios, estacionamientos ni ninguna otra zona común.";
const HORARIO_MUDANZA = "Las mudanzas solo se realizan los sábados de 08:30 a 18:00 hrs (una por día). Camionetas y camiones no pueden entrar a los estacionamientos: deben quedar en la calle, sin bloquear accesos ni portones; se debe dejar una garantía de 3 UF y, en una salida, presentar el salvoconducto.";
const MULTAS_TXT = {
  obra: "Multas si no se cumple (Reglamento de Copropiedad; UTM dic-2026 $72.802):\n - Trabajos ruidosos fuera de horario: leve, 1 UTM ($72.802)\n - Trabajos ruidosos en domingo o festivo: grave, 2 UTM ($145.604)\n - No informar a la administración los días y quién trabaja: leve, 1 UTM ($72.802)\n - Dejar materiales, escombros u objetos en pasillos, escaleras, descansos o accesos: grave, 2 UTM ($145.604)\n - Conectarse a la luz o el agua de los espacios comunes: grave, 2 UTM ($145.604)\n - Alteraciones que afecten espacios comunes: grave, 2 UTM ($145.604)\n - Modificación estructural sin autorización: gravísima, 3 UTM ($218.406)",
  servicio: "Multas si no se cumple (Reglamento de Copropiedad; UTM dic-2026 $72.802):\n - Trabajar fuera del horario permitido o sin identificarse en conserjería: leve, 1 UTM ($72.802)\n - Dejar cables sueltos, sin fijar o sin rotular en espacios comunes: leve, 1 UTM ($72.802)\n - No retirar el cable o equipo antiguo reemplazado: leve, 1 UTM ($72.802)\n - Perforar la fachada, muros o losas comunes sin autorización: grave, 2 UTM ($145.604)\n - Intervenir medidores, empalmes o cables de otra unidad o de servicios comunes: grave, 2 UTM ($145.604)\n - Cortar un servicio a otras unidades sin aviso autorizado: grave, 2 UTM ($145.604)",
  mudanza: "Multas si no se cumple (Reglamento de Copropiedad; UTM dic-2026 $72.802):\n - No respetar día, horario u otra norma del Reglamento Interno (aviso, camión en estacionamientos, etc.): leve, 1 UTM ($72.802)\n - Dejar cajas, muebles u objetos en pasillos, escaleras, descansos o accesos: grave, 2 UTM ($145.604)\n - Mudanza de salida sin salvoconducto o con gastos comunes impagos: grave, 2 UTM ($145.604)",
};
const AVISO_MULTA = "La multa se carga al gasto común y se cobra según la UTM del mes; si hay reincidencia o no se paga puede llegar a 6 UTM ($436.812). Los daños a espacios comunes se cobran aparte.";
function errorMudanza(d) {
  const f = String(d.fecha || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) return "Indica la fecha de la mudanza.";
  if (new Date(f + "T12:00:00Z").getUTCDay() !== 6) return "Las mudanzas solo se pueden realizar los sábados.";
  const min = new Date(Date.parse(hoyCl() + "T12:00:00Z") + 7 * 86400000).toISOString().slice(0, 10);
  if (f < min) return "La mudanza debe solicitarse con al menos 7 días de anticipación.";
  if (!(d.horaDesde >= "08:30" && d.horaHasta <= "18:00" && d.horaDesde < d.horaHasta)) return "El horario permitido para mudanzas es de 08:30 a 18:00 hrs.";
  return "";
}
const mudanzaEseDia = (lista, fecha, excepto) => lista.find(p => p.tipo === "mudanza" && p.estado === "autorizada" && p.datos && p.datos.fecha === fecha && p.id !== excepto);

// ── Cruce con el Registro de Copropietarios ──
function cruzar(lista, email, direccion, depto, rut) {
  const unidad = claveUnidad(direccion, depto);
  const r = lista.find(x => claveUnidad(x.direccion, x.depto) === unidad);
  const res = { unidad, enRegistro: !!r, correo: false, rol: "", rut: "sin_dato", cedula: false, alDia: false, faltan: [], duenoMail: "", duenoNombre: "" };
  if (!r) return res;
  const d = expandir(r.datos) || {}, ocup = expandir(r.ocupante) || {};
  let contactos = expandir(r.contactos) || []; if (!Array.isArray(contactos)) contactos = [];
  let docs = expandir(r.docs) || []; if (!Array.isArray(docs)) docs = [];
  const est = expandir(r.docsEstado) || {};
  const anio = new Date().getFullYear();
  res.duenoMail = correo(campo(r, "prop_mail")); res.duenoNombre = txt(campo(r, "prop_nombre"), 80);
  let rutReg = "", tipoCi = "";
  if (res.duenoMail === email) { res.correo = true; res.rol = "propietario"; rutReg = campo(r, "prop_rut"); tipoCi = "ci_dueno"; }
  else if (correo(d.res_mail) === email || correo(ocup.correo) === email) { res.correo = true; res.rol = /arrend/i.test(ocup.tipo || d.uso || "") ? "arrendatario" : "residente"; rutReg = d.res_rut || ""; tipoCi = "ci_arrendatario"; }
  else {
    const c = contactos.find(x => correo(x.correo) === email);
    if (c) { res.correo = true; res.rol = /dueñ|propiet/i.test(c.rol || "") ? "propietario" : /arrend/i.test(c.rol || "") ? "arrendatario" : "residente"; rutReg = c.rut || ""; tipoCi = res.rol === "propietario" ? "ci_dueno" : "ci_arrendatario"; }
  }
  if (res.correo) {
    const a = rutLimpio(rut), b = rutLimpio(rutReg);
    res.rut = !b ? "sin_dato" : a === b ? "coincide" : "distinto";
    res.cedula = est[tipoCi] === "ok" || docs.some(x => x && x.tipo === tipoCi && x.estado === "validado");
  }
  res.alDia = Number(r.anio) === anio && ["aprobado", "pendiente_revision"].includes(r.estado);
  const vig = x => x && x.estado !== "rechazado" && !(x.tipo === "dominio" && x.fecha && parseInt(String(x.fecha).slice(0, 4), 10) < anio);
  const arrienda = /arrend|prestada/i.test(d.uso || "") || !!ocup.activo;
  res.faltan = ["dominio", "ci_dueno"].concat(arrienda ? ["contrato", "ci_arrendatario"] : []).filter(t => est[t] !== "ok" && !docs.some(x => x && x.tipo === t && vig(x)));
  return res;
}

// Unidades del registro donde figura este correo (solo dirección, depto y rol)
function unidadesDe(lista, email) {
  const out = [];
  for (const r of lista) {
    const c = cruzar([r], email, r.direccion, r.depto, "");
    if (c.correo) out.push({ direccion: r.direccion, depto: r.depto, unidad: c.unidad, rol: c.rol, alDia: c.alDia });
  }
  return out;
}

function limpiarDatos(tipo, x) {
  x = x || {};
  const si = v => v === "si" ? "si" : v === "no" ? "no" : "";
  if (tipo === "mudanza") return {
    movimiento: x.movimiento === "salida" ? "salida" : "entrada", fecha: txt(x.fecha, 10), horaDesde: txt(x.horaDesde, 5), horaHasta: txt(x.horaHasta, 5),
    empresa: txt(x.empresa, 100), residenteNombre: txt(x.residenteNombre, 80), relacion: txt(x.relacion, 40), bodega: txt(x.bodega, 10), estacionamiento: txt(x.estacionamiento, 10), notas: txt(x.notas, 600),
  };
  if (tipo === "servicio") {
    const lista = (v, mapa) => (Array.isArray(v) ? v : []).filter(k => mapa[k]).slice(0, 10);
    return {
      servicios: lista(x.servicios, SERVICIOS), detalle: txt(x.detalle, 200), empresa: txt(x.empresa, 100), orden: txt(x.orden, 60), tecnicos: txt(x.tecnicos, 300), patente: txt(x.patente, 10).toUpperCase(),
      fechaInicio: txt(x.fechaInicio, 10), fechaTermino: txt(x.fechaTermino, 10), horaDesde: txt(x.horaDesde, 5), horaHasta: txt(x.horaHasta, 5),
      espacios: lista(x.espacios, ESPACIOS), perforaciones: si(x.perforaciones), cableComun: si(x.cableComun), retiro: si(x.retiro), corte: si(x.corte), descripcion: txt(x.descripcion, 1500),
    };
  }
  const esp = x.especialidades || {};
  return {
    calidad: txt(x.calidad, 20), afectaComun: si(x.afectaComun), afectaVecinos: si(x.afectaVecinos), descripcion: txt(x.descripcion, 2000),
    fechaInicio: txt(x.fechaInicio, 10), fechaTermino: txt(x.fechaTermino, 10), ejecutor: txt(x.ejecutor, 100),
    especialidades: { electrica: txt(esp.electrica, 800), agua: txt(esp.agua, 800), ventanas: txt(esp.ventanas, 800), piso: txt(esp.piso, 800), otros: txt(esp.otros, 800) },
  };
}

const ETQ_CRUCE = c => [
  c.correo ? "Correo registrado" : "Correo NO registrado en la unidad",
  c.rut === "coincide" ? "RUT coincide" : c.rut === "distinto" ? "RUT DISTINTO al registro" : "RUT sin dato en el registro",
  c.cedula ? "Cédula validada" : "Cédula no validada",
  c.alDia ? "Registro " + new Date().getFullYear() + " al día" : "Registro de copropietarios NO al día",
  "Rol: " + (c.rol || "sin rol"),
].join(" · ");

function resumen(p) {
  const d = p.datos || {};
  const l = [TIPOS[p.tipo] + " · " + p.codigo, "Unidad: " + p.direccion + " depto " + p.depto, "Solicitante: " + p.solicitante.nombre + " (" + (p.cruce.rol || "sin rol") + ")"];
  if (p.tipo === "mudanza") l.push((d.movimiento === "salida" ? "Salida" : "Entrada") + " el " + fechaCl(d.fecha) + " de " + d.horaDesde + " a " + d.horaHasta + " hrs" + (d.empresa ? " · " + d.empresa : ""));
  else if (p.tipo === "servicio") l.push("Servicio: " + etiquetas(d.servicios, SERVICIOS) + (d.detalle ? " · " + d.detalle : ""), "Empresa: " + d.empresa + (d.orden ? " · orden " + d.orden : ""), "Personal: " + d.tecnicos + (d.patente ? " · vehículo " + d.patente : ""), "Del " + fechaCl(d.fechaInicio) + " al " + fechaCl(d.fechaTermino) + ", de " + d.horaDesde + " a " + d.horaHasta + " hrs", "Espacios comunes: " + (etiquetas(d.espacios, ESPACIOS) || "ninguno") + " · corte de servicio a otras unidades: " + siNo(d.corte));
  else l.push("Del " + fechaCl(d.fechaInicio) + " al " + fechaCl(d.fechaTermino), "Trabajo: " + d.descripcion);
  return l.join("\n");
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (!PROJECT_ID || !CLIENT_EMAIL || !PRIVATE_KEY) throw new Error("Faltan variables FIREBASE_*");

    // ── Verificación pública de una declaración (enlace o código impreso en el documento) ──
    if (req.method === "GET" && req.query && req.query.verificar) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      const [vid, vcod] = String(req.query.verificar).split(".");
      const token = await getAccessToken();
      const p = vid ? await fsGetDoc(token, "permisos/" + vid) : null;
      const ok = p && String(vcod || "").toUpperCase().replace(/[^0-9A-F]/g, "") === codigoVerif(p).replace(/-/g, "");
      const est = p ? ((p.resolucion || {}).estado || p.estado) : "";
      const col = !ok ? "#B42318" : est === "autorizada" ? "#067647" : est === "rechazada" ? "#B42318" : "#B54708";
      const cuerpo = !p ? "No existe una solicitud con ese código." : !ok ? "El código no coincide. El documento fue modificado o ya no está vigente (por ejemplo, porque la solicitud cambió de estado). Pide a la administración una copia actualizada." :
        `<table style="width:100%;border-collapse:collapse;font-size:15px">${[["Solicitud", p.codigo], ["Trámite", TIPOS[p.tipo]], ["Unidad", p.direccion + " depto " + p.depto], [p.tipo === "mudanza" ? "Fecha" : "Fechas", p.tipo === "mudanza" ? fechaCl(p.datos.fecha) + " · " + p.datos.horaDesde + "–" + p.datos.horaHasta : fechaCl(p.datos.fechaInicio) + " al " + fechaCl(p.datos.fechaTermino)], ["Declaración firmada", fechaHoraCl(p.acepta && p.acepta.fecha)], ["Estado", ESTADO_TXT[est] || est], ["Resuelta", p.resolucion ? fechaHoraCl(p.resolucion.fecha) : "—"]].map(f => `<tr><td style="padding:6px;color:#475467;border-bottom:1px solid #EAECF0">${escH(f[0])}</td><td style="padding:6px;border-bottom:1px solid #EAECF0"><b>${escH(f[1])}</b></td></tr>`).join("")}</table>`;
      return res.status(ok ? 200 : 404).send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Verificación de permiso</title><body style="font-family:system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 16px;color:#101828"><div style="font-size:12px;color:#475467;text-transform:uppercase;letter-spacing:.06em">Comunidad Edificio 12 Norte · Verificación</div><h2 style="color:${col}">${!p ? "Código no encontrado" : !ok ? "✗ Documento no válido" : est === "autorizada" ? "✓ Permiso AUTORIZADO" : est === "rechazada" ? "Permiso RECHAZADO" : "Solicitud " + escH(ESTADO_TXT[est] || est)}</h2>${cuerpo}<p style="color:#98A2B3;font-size:12px;margin-top:20px">Esta página no muestra datos personales. Ante dudas: com12norte@gmail.com</p></body>`);
    }

    // ── Confirmación del propietario (enlace del correo) ──
    if (req.method === "GET") {
      const [id, f] = String((req.query && req.query.confirmar) || "").split(".");
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      const pagina = (t, m) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t}</title><body style="font-family:system-ui,sans-serif;max-width:520px;margin:48px auto;padding:0 16px;color:#101828"><h2>${t}</h2><p style="color:#475467;line-height:1.5">${m}</p><p style="color:#98A2B3;font-size:13px">Comunidad Edificio 12 Norte</p></body>`;
      if (!id || !f || f !== firmaConf(id)) return res.status(400).send(pagina("Enlace no válido", "El enlace no es válido o está incompleto."));
      const token = await getAccessToken();
      const p = await fsGetDoc(token, "permisos/" + id);
      if (!p) return res.status(404).send(pagina("Solicitud no encontrada", "La solicitud ya no existe."));
      const conf = p.confirmacionDueno || {};
      if (conf.estado !== "confirmada") {
        const hist = (p.historial || []).concat([{ fecha: new Date().toISOString(), accion: "Propietario confirmó la solicitud", por: conf.correo || "propietario" }]);
        await fsSet(token, "permisos/" + id, { confirmacionDueno: { ...conf, estado: "confirmada", fecha: new Date().toISOString() }, historial: hist }, ["confirmacionDueno", "historial"]);
        await enviarCorreo(ADMIN_MAIL, "[Permisos] Propietario confirmó " + p.codigo, "El propietario confirmó la solicitud " + p.codigo + " (" + p.direccion + " " + p.depto + ").\nRevísala en CondoAdmin → Permisos.");
      }
      return res.status(200).send(pagina("Solicitud confirmada", "Gracias. Confirmaste la solicitud " + p.codigo + " de tu unidad. La administración la revisará y avisará al solicitante."));
    }
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Método no permitido" });

    let body = req.body || {};
    if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
    const accion = String(body.accion || "");
    if (accion === "push_clave") return res.status(200).json({ ok: true, clave: clavesVapid().publica });
    const token = await getAccessToken();

    // ── Avisos al celular (administración, comité y conserjería) ──
    if (accion === "push_suscribir") {
      const email = await verificarIdToken(body.idToken);
      if (!email) return res.status(401).json({ ok: false, error: "Tu sesión venció. Vuelve a iniciar sesión." });
      const rol = await rolDe(token, email);
      if (![...ROLES_PUSH_ADMIN, "Conserjeria"].includes(rol)) return res.status(403).json({ ok: false, error: "Los avisos al celular están disponibles para administración y conserjería." });
      if (!(await guardarSuscripcion(token, email, rol, body.sub))) return res.status(400).json({ ok: false, error: "No se pudo activar los avisos en este equipo." });
      if (body.prueba) await enviarPush(token, [rol], { title: "CondoAdmin", body: "✅ Avisos activados en este equipo." });
      return res.status(200).json({ ok: true });
    }

    // ── Avisos para residentes (público, sin datos personales: solo torre y tipo de trabajo) ──
    if (accion === "avisos_publicos") {
      const hoy = hoyCl(), anio = Number(hoy.slice(0, 4)), mes = Number(hoy.slice(5, 7)), out = [];
      for (const a of await listarTodo(token, "avisos"))
        if (a.activo !== false && (!a.hasta || a.hasta >= hoy) && (!a.desde || a.desde <= hoy)) out.push({ id: a.id, texto: txt(a.texto, 300), nivel: a.nivel === "alerta" ? "alerta" : "info" });
      const hoyP = (await listarTodo(token, "permisos")).filter(p => p.estado === "autorizada" && p.datos && (p.tipo === "mudanza" ? p.datos.fecha === hoy : (p.datos.fechaInicio || "") <= hoy && hoy <= (p.datos.fechaTermino || p.datos.fechaInicio || "")));
      const NOMBRE = { mudanza: "mudanza", obra: "trabajos en un departamento", servicio: "instalación de servicios" }, porTorre = {};
      for (const p of hoyP) { const t = (String(p.direccion || "").match(/\d{4}/) || [""])[0]; if (t) (porTorre[t] = porTorre[t] || new Set()).add(p.tipo); }
      for (const [t, s] of Object.entries(porTorre)) out.push({ id: "hoy-" + t, nivel: "info", texto: "Hoy en la torre " + t + ": " + [...s].map(x => NOMBRE[x] || x).join(", ") + "." });
      if (hoyP.some(p => p.tipo === "servicio" && p.datos.corte === "si")) out.push({ id: "corte", nivel: "alerta", texto: "Hoy puede haber cortes breves de luz, agua o internet por una instalación de servicios." });
      if (mes <= 3) out.push({ id: "registro", nivel: "info", texto: "Recuerda actualizar el Registro de Copropietarios " + anio + ": lo necesitas para reportar incidencias y pedir permisos.", accion: "registro" });
      return res.status(200).json({ ok: true, avisos: out.slice(0, 6) });
    }

    // ── Ficha de una unidad: permisos, multas y estacionamiento (administración y Comité). Queda registrado quién la abrió ──
    if (accion === "ficha_unidad") {
      const email = await verificarIdToken(body.idToken);
      if (!email) return res.status(401).json({ ok: false, error: "Tu sesión venció. Vuelve a iniciar sesión." });
      const rol = await rolDe(token, email);
      if (![...ROLES_ADMIN, "Comite"].includes(rol)) return res.status(403).json({ ok: false, error: "Sin permiso." });
      const num = (String(body.direccion || "").match(/\d{4}/) || [""])[0], dep = String(body.depto || "").toUpperCase().trim();
      if (!num || !dep) return res.status(400).json({ ok: false, error: "Falta la unidad." });
      const es = (d, p) => (String(d || "").match(/\d{4}/) || [""])[0] === num && String(p || "").toUpperCase().trim() === dep;
      const permisos = (await listarTodo(token, "permisos")).filter(p => es(p.direccion, p.depto))
        .map(p => ({ id: p.id, codigo: p.codigo || "", tipo: p.tipo, estado: p.estado, creado: p.creado || "", desde: (p.datos && (p.datos.fechaInicio || p.datos.fecha)) || "", hasta: (p.datos && p.datos.fechaTermino) || "" }))
        .sort((a, b) => String(b.creado).localeCompare(String(a.creado))).slice(0, 15);
      const multas = (await listarTodo(token, "multas")).filter(m => es(m.direccion, m.depto))
        .map(m => ({ id: m.id, estado: m.estado || "", gravedad: m.gravedad || "", monto: m.monto || m.montoClp || "", creado: m.creado || "", codigoPermiso: m.codigoPermiso || "" }));
      const propios = (Array.isArray(body.estacs) ? body.estacs : []).map(String).slice(0, 6), estac = [];
      for (const r of await listarTodo(token, "parking_registros")) {
        const id = String(r._docId || r.id || ""), propio = propios.includes(id), recibe = es(r.torreCedido, r.deptoCedido) && r.usoEstacionamiento === "ceder_largo";
        if (!propio && !recibe) continue;
        estac.push({ id, propio, patentes: r.patentes || [], vehiculos: (r.vehiculos || []).map(v => ({ patente: v.patente || "", marca: v.marca || "", color: v.color || "" })),
          uso: r.usoEstacionamiento || "", estado: r.estadoRegistro || "", prestamo: r.usoEstacionamiento === "ceder_largo" ? { estado: r.estadoPrestamo || "pendiente", hasta: r.fechaVencP || "", a: [r.torreCedido, r.deptoCedido].filter(Boolean).join(" ") } : null });
      }
      try { await fsSet(token, "accesos_ficha/" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), { email, rol, unidad: num + "-" + dep, fecha: new Date().toISOString() }); } catch (_) { /* el registro de acceso no debe impedir ver la ficha */ }
      return res.status(200).json({ ok: true, permisos, multas: rol === "Comite" ? [] : multas, estac });
    }

    // ── Administración ──
    if (["avisos_listar", "avisos_guardar", "avisos_quitar", "listar", "archivo", "actualizar", "generar_copias", "pendientes_drive", "marcar_drive", "multas_listar", "multa_estado", "multa_crear"].includes(accion) || (accion === "declaracion" && body.idToken)) {
      const email = await verificarIdToken(body.idToken);
      if (!email) return res.status(401).json({ ok: false, error: "Tu sesión venció. Vuelve a iniciar sesión." });
      const rol = await rolDe(token, email);
      const admin = ROLES_ADMIN.includes(rol), conserje = rol === "Conserjeria";
      if (!admin && !conserje) return res.status(403).json({ ok: false, error: "Sin permiso para ver los permisos." });
      if (accion.startsWith("avisos_")) {
        if (!admin) return res.status(403).json({ ok: false, error: "Solo la administración publica avisos." });
        if (accion === "avisos_listar") return res.status(200).json({ ok: true, avisos: (await listarTodo(token, "avisos")).filter(a => a.activo !== false).map(a => { delete a._docId; return a; }).sort((a, b) => String(b.creado).localeCompare(String(a.creado))) });
        if (accion === "avisos_guardar") {
          const texto = txt(body.texto, 300); if (!texto) return res.status(400).json({ ok: false, error: "Escribe el aviso." });
          const fecha = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : "";
          const id = "AV" + Date.now().toString(36).toUpperCase();
          await fsSet(token, "avisos/" + id, { id, texto, nivel: body.nivel === "alerta" ? "alerta" : "info", desde: fecha(body.desde), hasta: fecha(body.hasta), activo: true, creado: new Date().toISOString(), por: email });
          return res.status(200).json({ ok: true, id });
        }
        const id = txt(body.id, 40); if (!id) return res.status(400).json({ ok: false, error: "Falta el aviso." });
        await fsSet(token, "avisos/" + id, { activo: false, quitado: new Date().toISOString(), quitadoPor: email }, ["activo", "quitado", "quitadoPor"]);
        return res.status(200).json({ ok: true });
      }

      if (accion === "listar") {
        let lista = (await listarTodo(token, "permisos")).map(p => { delete p._docId; return p; });
        lista.forEach(p => { if (p.confirmacionDueno) delete p.confirmacionDueno.firma; });
        if (!admin) {
          const hoy = hoyCl();
          lista = lista.filter(p => p.estado === "autorizada" && (p.tipo === "mudanza" ? p.datos.fecha === hoy : p.datos.fechaInicio <= hoy && hoy <= (p.datos.fechaTermino || p.datos.fechaInicio)))
            .map(p => ({ id: p.id, codigo: p.codigo, tipo: p.tipo, direccion: p.direccion, depto: p.depto, estado: p.estado, solicitante: { nombre: p.solicitante.nombre }, datos: p.tipo === "mudanza" ? { movimiento: p.datos.movimiento, fecha: p.datos.fecha, horaDesde: p.datos.horaDesde, horaHasta: p.datos.horaHasta, empresa: p.datos.empresa } : p.tipo === "servicio" ? { fechaInicio: p.datos.fechaInicio, fechaTermino: p.datos.fechaTermino, horaDesde: p.datos.horaDesde, horaHasta: p.datos.horaHasta, empresa: p.datos.empresa, tecnicos: p.datos.tecnicos, patente: p.datos.patente, espacios: p.datos.espacios, servicios: p.datos.servicios } : { fechaInicio: p.datos.fechaInicio, fechaTermino: p.datos.fechaTermino, ejecutor: p.datos.ejecutor, descripcion: p.datos.descripcion }, archivos: [], cruce: {} }));
        }
        lista.sort((a, b) => String(b.creado).localeCompare(String(a.creado)));
        return res.status(200).json({ ok: true, permisos: lista, rol: admin ? "admin" : "conserje" });
      }
      if (!admin) return res.status(403).json({ ok: false, error: "Solo la administración puede hacer esto." });

      if (accion === "archivo") {
        const a = await fsGetDoc(token, "permisos_archivos/" + encodeURIComponent(txt(body.fid, 80)));
        if (!a) return res.status(404).json({ ok: false, error: "Archivo no encontrado" });
        let b64 = a.b64 || "";
        for (let k = 1; k < (a.partes || 1); k++) { const p = await fsGetDoc(token, "permisos_archivos/" + encodeURIComponent(txt(body.fid, 80)) + "__" + k); b64 += (p && p.b64) || ""; }
        return res.status(200).json({ ok: true, nombre: a.nombre, mime: a.mime, b64 });
      }
      if (accion === "generar_copias") {
        let n = 0;
        for (const p of await listarTodo(token, "permisos")) {
          delete p._docId;
          if (!["autorizada", "rechazada", "terminada"].includes(p.estado)) continue;
          if ((p.archivos || []).some(a => a.clase === "declaracion" && (a.etapa === "autorizada" || a.etapa === "rechazada"))) continue;
          const h = (p.historial || []).filter(x => /^Estado: (autorizada|rechazada)/.test(x.accion || "")).pop() || {};
          const resolucion = p.resolucion || { estado: p.estado === "terminada" ? "autorizada" : p.estado, fecha: h.fecha || p.actualizado || p.creado, por: h.por || "administración" };
          const q = { ...p, resolucion };
          const copia = await guardarDeclaracion(token, q, resolucion.estado);
          const hist = (p.historial || []).concat([{ fecha: new Date().toISOString(), accion: "Copia de la declaración guardada (" + resolucion.estado + ", generada después), código " + codigoVerif(q), por: email }]);
          await fsSet(token, "permisos/" + p.id, { resolucion, archivos: (p.archivos || []).concat([copia]), historial: hist }, ["resolucion", "archivos", "historial"]);
          n++;
        }
        return res.status(200).json({ ok: true, generadas: n });
      }
      if (accion === "pendientes_drive") {
        const out = [];
        for (const p of await listarTodo(token, "permisos"))
          for (const a of p.archivos || []) if ((a.clase === "declaracion") && !a.drive) out.push({ tipo: "permiso", pid: p.id, fid: a.id, nombre: a.nombre, carpeta: "Permisos", anio: String(p.creado || "").slice(0, 4) });
        for (const m of await listarTodo(token, "multas")) { const a = (m.archivos || []).find(x => x.clase === "acta"); if (a && !a.drive) out.push({ tipo: "multa", pid: m.id, fid: a.id, nombre: a.nombre, carpeta: "Multas", anio: String(m.fecha || "").slice(0, 4) }); }
        return res.status(200).json({ ok: true, pendientes: out.slice(0, 40) });
      }
      if (accion === "marcar_drive") {
        const col = body.tipo === "multa" ? "multas" : "permisos", d = await fsGetDoc(token, col + "/" + txt(body.pid, 60));
        if (!d) return res.status(404).json({ ok: false, error: "No encontrado" });
        const url = String(body.url || ""); if (!/^https:\/\/(drive|docs)\.google\.com\//.test(url)) return res.status(400).json({ ok: false, error: "Enlace no válido" });
        const archivos = (d.archivos || []).map(a => a.id === body.fid ? { ...a, drive: url } : a);
        await fsSet(token, col + "/" + d.id, { archivos }, ["archivos"]);
        return res.status(200).json({ ok: true });
      }
      if (accion === "multas_listar") {
        const l = (await listarTodo(token, "multas")).map(m => { delete m._docId; return m; }).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
        return res.status(200).json({ ok: true, multas: l, utm: UTM_VALOR, utmMes: UTM_MES });
      }
      if (accion === "multa_estado") {
        const m = await fsGetDoc(token, "multas/" + txt(body.id, 60));
        if (!m) return res.status(404).json({ ok: false, error: "Multa no encontrada" });
        const est = ["pendiente", "cargada", "anulada"].includes(body.estado) ? body.estado : "";
        if (!est) return res.status(400).json({ ok: false, error: "Estado no válido" });
        if (est === "anulada" && !txt(body.nota)) return res.status(400).json({ ok: false, error: "Indica por qué se anula." });
        const ahora = new Date().toISOString();
        const hist = (m.historial || []).concat([{ fecha: ahora, accion: { pendiente: "Volvió a pendiente", cargada: "Cargada al gasto común", anulada: "Anulada" }[est], por: email, nota: txt(body.nota, 500) }]);
        await fsSet(token, "multas/" + m.id, { estado: est, historial: hist }, ["estado", "historial"]);
        return res.status(200).json({ ok: true });
      }
      if (accion === "multa_crear") {
        const p = await fsGetDoc(token, "permisos/" + txt(body.permisoId, 60));
        if (!p) return res.status(404).json({ ok: false, error: "Solicitud no encontrada" });
        const falta = txt(body.falta, 300), grav = GRAVEDAD[body.gravedad] ? body.gravedad : "";
        if (!falta || !grav) return res.status(400).json({ ok: false, error: "Indica la infracción y su gravedad." });
        const id = "MUL-" + Date.now().toString(36).toUpperCase() + nodeCrypto.randomBytes(2).toString("hex").toUpperCase();
        const fotos = (Array.isArray(body.fotos) ? body.fotos : []).filter(f => f && f.b64 && /^image\/(jpeg|png|webp)$/.test(f.mime)).slice(0, 4).map(f => ({ ...f, clase: "evidencia" }));
        const g = await guardarArchivos(token, id, fotos, ["evidencia"]);
        if (g.error) return res.status(400).json({ ok: false, error: g.error });
        const ahora = new Date().toISOString(), utm = GRAVEDAD[grav][1];
        const dueno = p.confirmacionDueno && p.confirmacionDueno.requerida ? p.confirmacionDueno.correo : "";
        const m = { id, permisoId: p.id, codigoPermiso: p.codigo, tipoPermiso: p.tipo, direccion: p.direccion, depto: p.depto, responsable: p.solicitante.nombre + " (RUT " + p.solicitante.rut + ")",
          falta, gravedad: grav, utm, pesos: utm * UTM_VALOR, utmValor: UTM_VALOR, nota: txt(body.nota, 1500), fecha: ahora, por: email, estado: "pendiente",
          declaracionTxt: "En la declaración de responsabilidad firmada el " + fechaHoraCl(p.acepta && p.acepta.fecha) + " (" + p.codigo + "), el responsable aceptó: " + ((p.acepta && p.acepta.textoDecl) || DECL_TXT[p.tipo] || ""),
          urlDeclaracion: urlVerif(p), notificados: [p.solicitante.email, dueno].filter(Boolean), archivos: g.lista, historial: [{ fecha: ahora, accion: "Infracción registrada", por: email }] };
        let fotosActa = fotos.reduce((s, f) => s + f.b64.length, 0) < 450000 ? fotos : [];
        const html = actaHTML(m, fotosActa), afid = id + "-acta";
        await fsSet(token, "permisos_archivos/" + afid, { permisoId: p.id, multaId: id, nombre: "Acta_" + id + ".html", mime: "text/html", clase: "acta", b64: Buffer.from(html, "utf8").toString("base64") });
        m.archivos = m.archivos.concat([{ id: afid, nombre: "Acta_" + id + ".html", clase: "acta", mime: "text/html" }]);
        await fsSet(token, "multas/" + id, m);
        const histP = (p.historial || []).concat([{ fecha: ahora, accion: "Infracción registrada " + id + ": " + falta + " (" + utm + " UTM)", por: email }]);
        await fsSet(token, "permisos/" + p.id, { multas: (p.multas || []).concat([id]), historial: histP }, ["multas", "historial"]);
        const cuerpo = "Estimado(a):\n\nLa administración registró una infracción al Reglamento de Copropiedad en la unidad " + p.direccion + " depto " + p.depto + ", relacionada con la solicitud " + p.codigo + ".\n\nInfracción: " + falta + "\nGravedad: " + GRAVEDAD[grav][0] + "\nMulta: " + utm + " UTM (" + pesos(utm * UTM_VALOR) + " según la UTM de " + UTM_MES + "), que se cargará al gasto común de la unidad." + (m.nota ? "\n\nObservaciones: " + m.nota : "") + "\n\nEsta multa se basa en la declaración de responsabilidad que se firmó al pedir el permiso. Puedes revisarla aquí:\n" + m.urlDeclaracion + "\n\nSi quieres presentar descargos, escribe a " + ADMIN_MAIL + " dentro de 5 días hábiles.\n\n— Administración, Comunidad Edificio 12 Norte";
        for (const to of m.notificados) await enviarCorreo(to, "[Edificio 12 Norte] Acta de infracción " + id + " · " + p.direccion + " " + p.depto, cuerpo);
        return res.status(200).json({ ok: true, id, notificados: m.notificados.length });
      }
      if (accion === "declaracion") {
        const p = await fsGetDoc(token, "permisos/" + txt(body.id, 60));
        if (!p) return res.status(404).json({ ok: false, error: "Solicitud no encontrada" });
        return res.status(200).json({ ok: true, html: await declaracionDe(token, p), codigo: codigoVerif(p) });
      }

      // actualizar: estado y/o inspección
      const id = txt(body.id, 60);
      const p = await fsGetDoc(token, "permisos/" + id);
      if (!p) return res.status(404).json({ ok: false, error: "Solicitud no encontrada" });
      const ahora = new Date().toISOString();
      const hist = p.historial || [], cambios = {}, campos = [];
      const nuevos = await guardarArchivos(token, id, body.archivos, ["inspeccion_pre", "inspeccion_post"]);
      if (nuevos.error) return res.status(400).json({ ok: false, error: nuevos.error });
      if (body.inspeccion && ["pre", "post"].includes(body.inspeccion.momento)) {
        const i = body.inspeccion, insp = { ...(p.inspeccion || {}) };
        insp[i.momento] = { resultado: i.resultado === "danos" ? "danos" : "sin_novedad", nota: txt(i.nota, 800), fecha: ahora, por: email, archivos: nuevos.lista.map(x => x.id) };
        cambios.inspeccion = insp; campos.push("inspeccion");
        hist.push({ fecha: ahora, accion: "Inspección " + (i.momento === "pre" ? "previa" : "posterior") + ": " + (insp[i.momento].resultado === "danos" ? "daños detectados" : "sin novedades"), por: email, nota: insp[i.momento].nota });
      }
      if (body.acuse && !p.acuse) {
        cambios.acuse = { fecha: ahora, por: email }; campos.push("acuse");
        hist.push({ fecha: ahora, accion: "Comité acusó recibo", por: email });
        await enviarCorreo(p.solicitante.email, "[Edificio 12 Norte] Acuso de recibo de tu solicitud " + p.codigo,
          "Hola " + p.solicitante.nombre + ":\n\nEl Comité recibió tu solicitud " + p.codigo + " (" + TIPOS[p.tipo] + ", " + p.direccion + " depto " + p.depto + ") y la está revisando. Te avisaremos por correo cuando sea autorizada.\n\n— Comunidad Edificio 12 Norte");
      }
      if (nuevos.lista.length) { cambios.archivos = (p.archivos || []).concat(nuevos.lista); campos.push("archivos"); }
      const est = String(body.estado || "");
      if (["autorizada", "rechazada", "terminada", "recibida"].includes(est) && est !== p.estado) {
        if (est === "rechazada" && !txt(body.motivo)) return res.status(400).json({ ok: false, error: "Indica el motivo del rechazo." });
        if (est === "autorizada" && p.tipo === "mudanza") { const otra = mudanzaEseDia(await listarTodo(token, "permisos"), p.datos.fecha, p.id); if (otra) return res.status(400).json({ ok: false, error: "Ya hay una mudanza autorizada ese día (" + otra.codigo + ", " + otra.direccion + " " + otra.depto + "). El reglamento permite una por día." }); }
        cambios.estado = est; cambios.motivo = txt(body.motivo, 800); cambios.actualizado = ahora; campos.push("estado", "motivo", "actualizado");
        if (est === "autorizada" || est === "rechazada") {
          cambios.resolucion = { estado: est, fecha: ahora, por: email }; campos.push("resolucion");
          const copia = await guardarDeclaracion(token, { ...p, ...cambios }, est);
          cambios.archivos = (cambios.archivos || p.archivos || []).concat([copia]); if (!campos.includes("archivos")) campos.push("archivos");
          hist.push({ fecha: ahora, accion: "Copia de la declaración guardada (" + est + "), código " + codigoVerif({ ...p, ...cambios }), por: email });
        }
        hist.push({ fecha: ahora, accion: "Estado: " + est, por: email, nota: cambios.motivo });
        if (est === "autorizada" && (p.tipo === "obra" || p.tipo === "servicio") && body.avisarTorres !== false && !p.avisoTorres) {
          const a = await avisarTorres(token, p);
          cambios.avisoTorres = { fecha: ahora, torres: a.torres, enviados: a.enviados }; campos.push("avisoTorres");
          hist.push({ fecha: ahora, accion: "Aviso a torres " + a.torres.join(" y ") + ": " + a.enviados + " correos", por: email });
        }
        const txtEst = { autorizada: "fue AUTORIZADA", rechazada: "fue RECHAZADA", terminada: "quedó cerrada como terminada", recibida: "volvió a quedar en revisión" }[est];
        await enviarCorreo(p.solicitante.email, "[Edificio 12 Norte] Tu solicitud " + p.codigo + " " + txtEst.replace(/^fue |^quedó |^volvió a quedar /, ""),
          "Hola " + p.solicitante.nombre + ":\n\nTu solicitud " + p.codigo + " (" + TIPOS[p.tipo] + ", " + p.direccion + " depto " + p.depto + ") " + txtEst + "." + (cambios.motivo ? "\n\nMotivo / comentario de la administración:\n" + cambios.motivo : "") + (est === "autorizada" ? "\n\nRecuerda: " + (p.tipo === "mudanza" ? HORARIO_MUDANZA + " Avisa en conserjería al llegar." : HORARIO_OBRA) + "\n\n" + MULTAS_TXT[p.tipo] + "\n" + AVISO_MULTA : "") + "\n\n— Comunidad Edificio 12 Norte");
      }
      if (!campos.length) return res.status(400).json({ ok: false, error: "No hay cambios" });
      cambios.historial = hist; campos.push("historial");
      await fsSet(token, "permisos/" + id, cambios, campos);
      return res.status(200).json({ ok: true });
    }

    // ── Residente ──
    const email = correo(body.email);
    if (!/^\S+@\S+\.\S+$/.test(email) || !sesionValida(email, body.sesion)) return res.status(401).json({ ok: false, error: "Tu acceso venció. Confirma tu correo de nuevo." });

    if (accion === "fecha_libre") {
      const f = txt(body.fecha, 10);
      return res.status(200).json({ ok: true, libre: !mudanzaEseDia(await listarTodo(token, "permisos"), f) });
    }
    if (accion === "unidades") {
      return res.status(200).json({ ok: true, unidades: unidadesDe(await listarTodo(token, "copropietarios"), email) });
    }
    if (accion === "mis_permisos") {
      const mias = (await listarTodo(token, "permisos")).filter(p => p.solicitante && p.solicitante.email === email)
        .map(p => ({ codigo: p.codigo, tipo: p.tipo, direccion: p.direccion, depto: p.depto, estado: p.estado, motivo: p.motivo || "", creado: p.creado, datos: p.datos, confirmacionDueno: p.confirmacionDueno ? { requerida: p.confirmacionDueno.requerida, estado: p.confirmacionDueno.estado } : null }))
        .sort((a, b) => String(b.creado).localeCompare(String(a.creado)));
      return res.status(200).json({ ok: true, permisos: mias });
    }
    if (accion === "declaracion") {
      const p = (await listarTodo(token, "permisos")).find(x => x.codigo === txt(body.codigo, 60) && x.solicitante && x.solicitante.email === email);
      if (!p) return res.status(404).json({ ok: false, error: "No encontramos esa solicitud a tu nombre." });
      delete p._docId;
      return res.status(200).json({ ok: true, html: await declaracionDe(token, p), codigo: codigoVerif(p) });
    }
    if (accion === "crear") {
      const tipo = TIPOS[body.tipo] ? body.tipo : "";
      if (!tipo) return res.status(400).json({ ok: false, error: "Elige el tipo de trámite." });
      const direccion = txt(body.direccion, 60), depto = txt(body.depto, 10).toUpperCase();
      const nombre = txt(body.nombre, 80), rut = txt(body.rut, 15), telefono = txt(body.telefono, 20);
      if (!direccion || !depto || !nombre || rutLimpio(rut).length < 7) return res.status(400).json({ ok: false, error: "Completa unidad, nombre y RUT." });
      if (body.acepta !== true) return res.status(400).json({ ok: false, error: "Debes aceptar la declaración de responsabilidad." });
      const datos = limpiarDatos(tipo, body.datos);
      if (tipo === "mudanza") {
        const e = errorMudanza(datos); if (e) return res.status(400).json({ ok: false, error: e });
        if (mudanzaEseDia(await listarTodo(token, "permisos"), datos.fecha)) return res.status(400).json({ ok: false, error: "Ese sábado ya tiene una mudanza autorizada (solo se permite una por día). Elige otra fecha." });
      }
      if (tipo === "servicio") {
        if (!datos.servicios.length) return res.status(400).json({ ok: false, error: "Indica qué servicio se instalará." });
        if (!datos.empresa || !datos.tecnicos) return res.status(400).json({ ok: false, error: "Indica la empresa y el personal que ingresará." });
        if (!datos.fechaInicio || !datos.fechaTermino || datos.fechaTermino < datos.fechaInicio) return res.status(400).json({ ok: false, error: "Revisa las fechas de la instalación." });
        if (!(datos.horaDesde && datos.horaHasta && datos.horaDesde < datos.horaHasta)) return res.status(400).json({ ok: false, error: "Indica el horario de la instalación." });
        if (!datos.perforaciones || !datos.cableComun || !datos.retiro || !datos.corte) return res.status(400).json({ ok: false, error: "Responde las preguntas sí/no." });
      }
      if (tipo === "obra" && (!datos.descripcion || !datos.fechaInicio || !datos.fechaTermino || !datos.afectaComun || !datos.afectaVecinos)) return res.status(400).json({ ok: false, error: "Completa la descripción, las fechas y las preguntas sí/no." });

      const cruce = cruzar(await listarTodo(token, "copropietarios"), email, direccion, depto, rut);
      cruce.identidad = cruce.correo && cruce.rut === "coincide" && cruce.cedula ? "verificada" : "por_verificar";
      // Solo pueden pedir permisos quienes están en el Registro de Copropietarios de esa unidad
      if (!cruce.correo) return res.status(403).json({ ok: false, noRegistro: true, error: "Tu correo no está en el Registro de Copropietarios de " + direccion + " " + depto + ". Completa o actualiza el registro y vuelve a intentarlo." });
      if (!cruce.alDia) return res.status(403).json({ ok: false, noRegistro: true, error: "El Registro de Copropietarios de " + direccion + " " + depto + " no está al día (" + new Date().getFullYear() + "). Actualiza el registro de tu unidad y vuelve a intentarlo." });
      const arch = Array.isArray(body.archivos) ? body.archivos : [];
      if (cruce.identidad !== "verificada" && !arch.some(a => a && a.clase === "carnet")) {
        return res.status(400).json({ ok: false, pideCarnet: true, error: "No pudimos verificar tu identidad con el Registro de Copropietarios. Adjunta una foto de tu carnet por ambos lados." });
      }
      const id = "PER-" + Date.now().toString(36).toUpperCase() + nodeCrypto.randomBytes(2).toString("hex").toUpperCase();
      if (!arch.some(a => a && a.clase === "firma" && a.b64)) return res.status(400).json({ ok: false, error: "Falta la firma de la declaración." });
      const g = await guardarArchivos(token, id, arch, ["foto", "carnet", "firma"]);
      if (g.error) return res.status(400).json({ ok: false, error: g.error });
      const ahora = new Date().toISOString();
      // Si no es el propietario, el propietario debe confirmar (sus datos se toman del registro; el solicitante no los ve)
      const requiere = cruce.rol !== "propietario";
      const p = {
        id, codigo: id, tipo, direccion, depto, unidad: cruce.unidad, estado: "recibida", motivo: "", creado: ahora,
        solicitante: { nombre, rut, email, telefono, rol: cruce.rol || "no registrado" },
        datos, acepta: { fecha: ahora, texto: "declaracion_" + tipo + "_v1", textoDecl: DECL_TXT[tipo], firmaSha: sha(String((arch.find(a => a && a.clase === "firma") || {}).b64 || "").replace(/^data:[^,]*,/, "")) },
        cruce: { correo: cruce.correo, rol: cruce.rol, rut: cruce.rut, cedula: cruce.cedula, alDia: cruce.alDia, faltan: cruce.faltan, enRegistro: cruce.enRegistro, identidad: cruce.identidad },
        confirmacionDueno: { requerida: requiere, estado: requiere ? (cruce.duenoMail ? "pendiente" : "sin_correo") : "no_aplica", correo: requiere ? cruce.duenoMail : "" },
        archivos: g.lista, historial: [{ fecha: ahora, accion: "Solicitud ingresada", por: email }],
      };
      p.archivos = p.archivos.concat([await guardarDeclaracion(token, p, "firmada")]);
      await fsSet(token, "permisos/" + id, p);

      const linea = resumen(p);
      await enviarCorreo(email, "[Edificio 12 Norte] Recibimos tu solicitud " + id,
        "Hola " + nombre + ":\n\nRecibimos tu solicitud. La administración la revisará y te avisará por correo si fue autorizada.\n\n" + linea +
        (requiere && cruce.duenoMail ? "\n\nComo no figuras como propietario, le pedimos al propietario de la unidad que la confirme." : "") +
        "\n\n" + (tipo === "mudanza" ? HORARIO_MUDANZA : HORARIO_OBRA) + "\n\n" + MULTAS_TXT[tipo] + "\n" + AVISO_MULTA + "\n\nAceptaste la declaración de responsabilidad el " + fechaCl(ahora) + ".\n\n— Comunidad Edificio 12 Norte");
      if (requiere && cruce.duenoMail) {
        await enviarCorreo(cruce.duenoMail, "[Edificio 12 Norte] Confirma la solicitud de tu unidad " + direccion + " " + depto,
          "Hola" + (cruce.duenoNombre ? " " + cruce.duenoNombre : "") + ":\n\n" + nombre + " ingresó esta solicitud para tu unidad:\n\n" + linea +
          "\n\nComo propietario, eres responsable de los daños que se puedan causar a los espacios comunes. Si estás de acuerdo, confírmala aquí:\n" +
          SITE_URL + "/api/permisos?confirmar=" + id + "." + firmaConf(id) + "\n\nSi no la reconoces, ignora este correo y avisa a la administración.\n\n— Comunidad Edificio 12 Norte");
      }
      await enviarPush(token, ROLES_PUSH_ADMIN, { title: "📝 Nueva solicitud de " + ({ mudanza: "mudanza", obra: "obra", servicio: "instalación de servicios" }[tipo]), body: direccion + " depto " + depto + " · revísala en Permisos", url: "/?ir=permisos" });
      await enviarCorreo(ADMIN_MAIL, "[Permisos] Nueva solicitud " + id + " · " + direccion + " " + depto, linea + "\n\nCruce: " + ETQ_CRUCE(cruce) + "\n\nRevísala en CondoAdmin → Permisos y formularios.");
      return res.status(200).json({ ok: true, codigo: id, confirmacionDueno: p.confirmacionDueno.estado });
    }
    return res.status(400).json({ ok: false, error: "Acción no válida" });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ ok: false, error: "Error del servidor. Intenta de nuevo en unos minutos." });
  }
}

// Guarda adjuntos (cada uno en su documento, porque Firestore admite hasta 1 MB por documento)
async function guardarArchivos(token, pid, arch, clases) {
  const lista = [];
  arch = (Array.isArray(arch) ? arch : []).filter(a => a && a.b64);
  if (arch.length > MAX_ARCH) return { error: "Máximo " + MAX_ARCH + " archivos." };
  if (arch.reduce((s, a) => s + String(a.b64).length, 0) > MAX_TOTAL) return { error: "Los archivos pesan demasiado. Sube menos fotos." };
  for (let i = 0; i < arch.length; i++) {
    const a = arch[i], b64 = String(a.b64).replace(/^data:[^,]*,/, "");
    if (b64.length > MAX_B64) return { error: "Un archivo pesa más de 2,5 MB (" + txt(a.nombre, 40) + ")." };
    const mime = /^(image\/(jpeg|png|webp)|application\/pdf)$/.test(a.mime) ? a.mime : "";
    if (!mime) return { error: "Solo se aceptan fotos (JPG/PNG) o PDF." };
    const clase = clases.includes(a.clase) ? a.clase : clases[0];
    const fid = pid + "-" + Date.now().toString(36) + i;
    const partes = Math.ceil(b64.length / PARTE) || 1;
    for (let k = 1; k < partes; k++) await fsSet(token, "permisos_archivos/" + fid + "__" + k, { permisoId: pid, parteDe: fid, b64: b64.slice(k * PARTE, (k + 1) * PARTE) });
    await fsSet(token, "permisos_archivos/" + fid, { permisoId: pid, nombre: txt(a.nombre, 80), mime, clase, partes, b64: b64.slice(0, PARTE) });
    lista.push({ id: fid, nombre: txt(a.nombre, 80), clase, mime });
  }
  return { lista };
}
