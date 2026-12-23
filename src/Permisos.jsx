import { useState, useEffect, useRef } from "react";
import { confirmar } from "./confirmar.js";

// ── Permisos y formularios: mudanzas y arreglos/modificaciones/obras ──────────
// Residente: página pública (?permisos). Entra con su correo + código; el servidor cruza con el Registro.
// Administración: lista, revisión y autorización dentro de CondoAdmin. Conserjería: autorizadas de hoy.

const API = "/api/permisos";
const API_CODIGO = "/api/residente-codigo";
// Backend de Apps Script (Drive de com12norte): convierte documentos a PDF y los guarda en "CondoAdmin – Archivo"
const GAS_ARCHIVO = "https://script.google.com/macros/s/AKfycbxKRCFQItt75ZYhqNVhY4y691BYD62uV8wSOxfC3RFN8KJvdNJS_1TbvP-72GXpIAUV/exec";
// Abre un documento HTML en una pestaña nueva (la pestaña se abre antes de esperar, para que el navegador no la bloquee)
const abrirDoc = async (pedir, onError) => {
  const w = window.open("", "_blank");
  if (w) w.document.write("<p style='font-family:system-ui;padding:20px'>Abriendo documento…</p>");
  const r = await pedir();
  if (!r.ok || !r.html) { if (w) w.close(); onError && onError(r.error || "No se pudo abrir el documento"); return; }
  if (w) { w.document.open(); w.document.write(r.html); w.document.close(); }
  else { const u = URL.createObjectURL(new Blob([r.html], { type: "text/html" })); window.location.href = u; }
};
const b64Texto = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
const post = async (url, body) => {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  let j = {}; try { j = await r.json(); } catch (e) {}
  return { ok: r.ok && j.ok === true, ...j };
};

const C = { txt: "#101828", sub: "#475467", line: "#E4E7EC", bg: "#F4F5F7", pri: "#1E3A5F", ok: "#067647", okBg: "#ECFDF3", warn: "#B54708", warnBg: "#FFFAEB", err: "#B42318", errBg: "#FEF3F2" };
const card = { background: "#fff", border: "1px solid " + C.line, borderRadius: 14, padding: 16, marginBottom: 14 };
const inp = { width: "100%", boxSizing: "border-box", minHeight: 42, padding: "9px 12px", borderRadius: 10, border: "1px solid #D0D5DD", fontSize: 15, fontFamily: "inherit", color: C.txt, background: "#fff" };
const lbl = { display: "block", fontSize: 13, fontWeight: 600, color: "#344054", marginBottom: 5 };
const btn = (pri, extra) => ({ minHeight: 42, padding: "0 16px", borderRadius: 10, border: pri ? 0 : "1px solid #D0D5DD", background: pri ? C.pri : "#fff", color: pri ? "#fff" : C.txt, fontWeight: 600, fontSize: 14, cursor: "pointer", fontFamily: "inherit", ...extra });
const chip = (c, bg) => ({ display: "inline-block", fontSize: 12, fontWeight: 600, color: c, background: bg, borderRadius: 999, padding: "3px 10px", whiteSpace: "nowrap" });
const Campo = ({ t, children, ayuda }) => <div style={{ marginBottom: 12 }}><label style={lbl}>{t}</label>{children}{ayuda && <div style={{ fontSize: 12, color: C.sub, marginTop: 4 }}>{ayuda}</div>}</div>;
const fmtRut = v => { const s = String(v || "").toUpperCase().replace(/[^0-9K]/g, "").slice(0, 9); if (s.length < 2) return s; const c = s.slice(0, -1).replace(/\B(?=(\d{3})+(?!\d))/g, "."); return c + "-" + s.slice(-1); };
const fCl = iso => { const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[3] + "-" + m[2] + "-" + m[1] : ""; };
const hoyIso = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const TIPOS = { mudanza: "Mudanza", obra: "Arreglo, modificación u obra", servicio: "Instalación de servicios" };
const ICONO = { mudanza: "🚚", obra: "🛠️", servicio: "📡" };
const SERVICIOS = [["telecom", "📶 Telecomunicaciones (internet, TV, telefonía)"], ["electricidad", "⚡ Electricidad (medidor, empalme, potencia, cargador)"], ["agua", "💧 Agua (medidor o remarcador)"], ["gas", "🔥 Gas"], ["otro", "Otro"]];
const ESPACIOS = [["medidores", "Sala de medidores"], ["shaft", "Shaft o ductos"], ["techo", "Techo o azotea"], ["fachada", "Fachada o muros exteriores"], ["estacionamiento", "Estacionamiento"], ["pasillos", "Pasillos y escaleras"]];
const etq = (arr, lista) => (arr || []).map(k => (lista.find(x => x[0] === k) || [k, k])[1]).join(", ");
const EST = { recibida: ["Recibida", "#175CD3", "#EFF8FF"], autorizada: ["Autorizada", C.ok, C.okBg], rechazada: ["Rechazada", C.err, C.errBg], terminada: ["Terminada", "#344054", "#F2F4F7"] };

// Foto liviana (máx. ~1400 px, JPEG) en base64; PDF tal cual si es chico
const leerArchivo = (file, clase) => new Promise((resolve, reject) => {
  if (file.type === "application/pdf") {
    if (file.size > 2.5 * 1024 * 1024) return reject(new Error("El PDF " + file.name + " pesa más de 2,5 MB. Comprímelo o envía una foto."));
    const fr = new FileReader(); fr.onload = () => resolve({ nombre: file.name, mime: file.type, clase, b64: String(fr.result).split(",")[1] }); fr.onerror = reject; fr.readAsDataURL(file); return;
  }
  if (!/^image\//.test(file.type)) return reject(new Error("Solo fotos o PDF."));
  const url = URL.createObjectURL(file), img = new Image();
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("No se pudo leer la foto " + file.name)); };
  img.onload = () => {
    const k = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
    resolve({ nombre: file.name.replace(/\.\w+$/, "") + ".jpg", mime: "image/jpeg", clase, b64: c.toDataURL("image/jpeg", 0.7).split(",")[1] });
  };
  img.src = url;
});

const HORARIO = {
  servicio: "Instalaciones: lunes a viernes de 09:00 a 13:00 y de 14:00 a 18:00 hrs; sábados de 10:00 a 13:00 hrs. Domingos y festivos NO están permitidos. El personal debe identificarse en conserjería al entrar y al salir, usar los ductos existentes y no dejar cables sueltos ni materiales en los espacios comunes.",
  mudanza: "Las mudanzas solo se realizan los SÁBADOS de 08:30 a 18:00 hrs, una por día, y se solicitan con al menos 7 días de anticipación.",
  obra: "Trabajos ruidosos: lunes a viernes de 09:00 a 13:00 y de 14:00 a 18:00 hrs; sábados de 10:00 a 13:00 hrs. Domingos y festivos NO están permitidos. No se pueden dejar materiales ni escombros, ni trabajar, en los espacios comunes: escaleras, descansos, pasillos, salida de los departamentos, patios, estacionamientos ni ninguna otra zona común.",
};
// Multas por caso según el Reglamento de Copropiedad (RC 280125) y el Reglamento Interno. UTM de diciembre de 2026: $72.802
const L = "leve: 1 UTM ($72.802)", G = "grave: 2 UTM ($145.604)", GG = "gravísima: 3 UTM ($218.406)";
const MULTAS = {
  servicio: [
    ["Trabajar fuera del horario permitido o sin identificarse en conserjería", L],
    ["Dejar cables sueltos, sin fijar o sin rotular en espacios comunes", L],
    ["No retirar el cable o equipo antiguo reemplazado", L],
    ["Perforar la fachada, muros o losas comunes sin autorización", G],
    ["Intervenir medidores, empalmes o cables de otra unidad o de servicios comunes", G],
    ["Cortar un servicio a otras unidades sin aviso autorizado", G],
  ],
  obra: [
    ["Trabajos ruidosos fuera del horario permitido", L],
    ["Trabajos ruidosos en domingo o festivo", G],
    ["No informar a la administración los días del trabajo y quién lo realiza", L],
    ["Dejar materiales, escombros u objetos en pasillos, escaleras, descansos o accesos", G],
    ["Conectarse a la luz o el agua de los espacios comunes para trabajar", G],
    ["Alteraciones que afecten espacios comunes o el volumen de aire", G],
    ["Modificación estructural sin autorización (botar muros, intervenir cadenas, etc.)", GG],
  ],
  mudanza: [
    ["No respetar el día y horario de mudanza u otra norma del Reglamento Interno (aviso, camión en estacionamientos, etc.)", L],
    ["Dejar cajas, muebles u objetos en pasillos, escaleras, descansos o accesos", G],
    ["Mudanza de salida sin salvoconducto o con gastos comunes impagos", G],
  ],
};
const MULTA_NOTA = "La multa se carga al gasto común y se cobra según la UTM del mes. Si hay reincidencia o no se paga, puede llegar a 6 UTM ($436.812). Los daños a espacios comunes se cobran aparte.";
const esSabado = f => /^\d{4}-\d{2}-\d{2}$/.test(f) && new Date(f + "T12:00:00Z").getUTCDay() === 6;
const minMudanza = () => { const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000 + 7 * 86400000); return d.toISOString().slice(0, 10); };
const DECL = {
  servicio: "Declaro que la instalación se realizará solo de lunes a viernes de 09:00 a 13:00 y de 14:00 a 18:00 hrs y los sábados de 10:00 a 13:00 hrs, nunca domingos ni festivos; que el personal de la empresa se identificará en conserjería al ingresar y retirarse; que se usarán los ductos y canalizaciones existentes y no se perforarán la fachada, los muros ni las losas comunes sin autorización escrita de la administración; que no se intervendrán medidores, empalmes, cajas ni cables de otras unidades ni de los servicios comunes; que el cable nuevo quedará ordenado, fijado y rotulado con el número de la unidad, y que se retirará el cable o equipo antiguo que se reemplace; que no se cortará la luz, el agua ni otro servicio a otras unidades sin aviso previo autorizado; que se dejarán limpios los espacios comunes usados; y que asumo la responsabilidad por cualquier daño que el personal cause a los bienes comunes o a otras unidades. Declaro conocer las multas que el Reglamento de Copropiedad establece para cada infracción, indicadas en este formulario, y acepto que se carguen al gasto común de la unidad.",
  mudanza: "Me comprometo a realizar la mudanza un sábado entre las 08:30 y las 18:00 hrs, a que el camión no ingrese a los estacionamientos, a dejar una garantía de 3 UF para cubrir eventuales daños y, si es una salida, a presentar el salvoconducto. Declaro que asumo la responsabilidad total y económica por cualquier daño, rotura o deterioro que se cause a los bienes comunes (escaleras, descansos, pasillos, paredes, luminarias, puertas, portones, jardines, etc.) durante la mudanza, sea causado por mí, por los residentes o por el personal de la empresa de transporte; que respetaré el horario autorizado y las normas del Reglamento de Copropiedad; y que la administración podrá revisar los espacios comunes antes y después de la mudanza. Declaro conocer las multas que el Reglamento de Copropiedad establece para cada infracción, indicadas en este formulario, y acepto que se carguen al gasto común de la unidad.",
  obra: "Declaro que los trabajos ruidosos se realizarán solo de lunes a viernes de 09:00 a 13:00 y de 14:00 a 18:00 hrs y los sábados de 10:00 a 13:00 hrs, nunca domingos ni festivos; que se ejecutarán conforme a la normativa vigente y al Reglamento de Copropiedad; que no se intervendrán elementos estructurales ni bienes comunes sin autorización; que el ingreso y retiro de materiales, herramientas y escombros se hará protegiendo escaleras, descansos, pasillos, puertas y accesos, y que cualquier daño que se cause a los espacios comunes durante ese traslado será de mi cargo; que no dejaré materiales ni escombros, ni se trabajará, en los espacios comunes (escaleras, descansos, pasillos, salida de los departamentos, patios, estacionamientos ni ninguna otra zona común); que asumo la responsabilidad por los daños que se causen a los bienes comunes o a otras unidades; y que mantendré limpios los espacios comunes y retiraré los escombros por mi cuenta. Declaro conocer las multas que el Reglamento de Copropiedad establece para cada infracción, indicadas en este formulario, y acepto que se carguen al gasto común de la unidad.",
};

// ═════════════════════════════ PÁGINA DEL RESIDENTE ═════════════════════════════
export function PermisosPublico() {
  // Usa el acceso de permisos o, si el residente ya confirmó su correo en CondoAdmin, ese mismo acceso
  const guardada = (() => { for (const k of ["permisos_acceso", "ca_acceso"]) { try { const a = JSON.parse(localStorage.getItem(k) || "null"); if (a && a.email && a.sesion && a.hasta > Date.now()) return a; } catch (e) {} } return null; })();
  const [acc, setAcc] = useState(guardada && guardada.hasta > Date.now() ? guardada : null);
  const [paso, setPaso] = useState(acc ? "inicio" : "correo"), [avisoReg, setAvisoReg] = useState("");
  const [email, setEmail] = useState(acc ? acc.email : ""), [codigo, setCodigo] = useState("");
  const [msg, setMsg] = useState(null), [ocup, setOcup] = useState(false);
  const [unidades, setUnidades] = useState([]), [mis, setMis] = useState([]);
  const [hecho, setHecho] = useState(null);

  useEffect(() => { document.title = "Permisos · Edificio 12 Norte"; }, []);
  const cargar = async a => {
    const [u, m] = await Promise.all([post(API, { accion: "unidades", email: a.email, sesion: a.sesion }), post(API, { accion: "mis_permisos", email: a.email, sesion: a.sesion })]);
    if (!u.ok) { if (/venció/.test(u.error || "")) salir(); return; }
    setUnidades(u.unidades || []); setMis(m.permisos || []);
  };
  useEffect(() => { if (acc) cargar(acc); }, [acc]);
  const salir = () => { try { localStorage.removeItem("permisos_acceso"); } catch (e) {} setAcc(null); setPaso("correo"); };

  const enviarCodigo = async () => {
    setMsg(null); setOcup(true);
    const r = await post(API_CODIGO, { accion: "enviar", email: email.trim(), para: "permisos" });
    setOcup(false);
    if (!r.ok) return setMsg(["err", r.error || "No se pudo enviar el código."]);
    setPaso("codigo"); setMsg(["ok", "Te enviamos un código de 6 dígitos a " + email.trim() + ". Revisa también spam."]);
  };
  const verificar = async () => {
    setMsg(null); setOcup(true);
    const r = await post(API_CODIGO, { accion: "verificar", email: email.trim(), codigo });
    setOcup(false);
    if (!r.ok) return setMsg(["err", r.error || "Código incorrecto."]);
    const a = { email: email.trim().toLowerCase(), sesion: r.sesion, hasta: r.hasta };
    try { localStorage.setItem("permisos_acceso", JSON.stringify(a)); } catch (e) {}
    setAcc(a); setPaso("inicio"); setMsg(null);
  };

  const marco = hijo => (
    <div style={{ minHeight: "100vh", background: C.bg, fontFamily: "Inter, system-ui, sans-serif", color: C.txt }}>
      <div style={{ background: "#fff", borderBottom: "1px solid " + C.line, padding: "14px 16px" }}>
        <div style={{ maxWidth: 720, margin: "0 auto", display: "flex", alignItems: "center", gap: 10 }}>
          <div style={{ width: 34, height: 34, borderRadius: 9, background: C.pri, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700 }}>12</div>
          <div style={{ flex: 1 }}><div style={{ fontWeight: 700 }}>Permisos y formularios</div><div style={{ fontSize: 12, color: C.sub }}>Comunidad Edificio 12 Norte</div></div>
          {acc && <button style={btn(false, { minHeight: 36, fontSize: 13 })} onClick={salir}>Salir</button>}
        </div>
      </div>
      <div style={{ maxWidth: 720, margin: "0 auto", padding: 16 }}>
        {msg && <div style={{ ...card, background: msg[0] === "err" ? C.errBg : C.okBg, color: msg[0] === "err" ? C.err : C.ok, borderColor: "transparent" }}>{msg[1]}</div>}
        {hijo}
      </div>
    </div>);

  if (paso === "correo" || paso === "codigo") return marco(
    <div style={card}>
      <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>Solicitar un permiso</h1>
      <p style={{ color: C.sub, fontSize: 14, marginTop: 0, marginBottom: 14 }}>Mudanzas, obras o arreglos en tu unidad e instalación de servicios (internet, luz, agua). Para empezar, confirma tu correo: te enviaremos un código.</p>
      <Campo t="Correo electrónico"><input style={inp} type="email" value={email} disabled={paso === "codigo"} onChange={e => setEmail(e.target.value)} placeholder="tucorreo@ejemplo.cl" /></Campo>
      {paso === "codigo" && <Campo t="Código de 6 dígitos"><input style={inp} inputMode="numeric" maxLength={6} value={codigo} onChange={e => setCodigo(e.target.value.replace(/\D/g, ""))} /></Campo>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {paso === "correo" ? <button style={btn(true)} disabled={ocup || !/\S+@\S+\.\S+/.test(email)} onClick={enviarCodigo}>{ocup ? "Enviando…" : "Enviar código"}</button>
          : <><button style={btn(true)} disabled={ocup || codigo.length !== 6} onClick={verificar}>{ocup ? "Verificando…" : "Ingresar"}</button><button style={btn(false)} onClick={() => { setPaso("correo"); setCodigo(""); setMsg(null); }}>Cambiar correo</button></>}
      </div>
    </div>);

  if (hecho) return marco(
    <div style={card}>
      <h2 style={{ marginTop: 0 }}>✅ Solicitud enviada</h2>
      <p>Tu número de solicitud es <b>{hecho.codigo}</b>. Te enviamos el comprobante a tu correo.</p>
      {hecho.confirmacionDueno === "pendiente" && <p style={{ color: C.warn }}>Como no figuras como propietario de la unidad, le pedimos al propietario que la confirme por correo.</p>}
      {hecho.confirmacionDueno === "sin_correo" && <p style={{ color: C.warn }}>La unidad no tiene correo de propietario registrado; la administración lo contactará.</p>}
      <p style={{ color: C.sub }}>La administración la revisará y te avisará por correo si fue autorizada.</p>
      <button style={btn(true)} onClick={() => { setHecho(null); setPaso("inicio"); cargar(acc); }}>Volver</button>
    </div>);

  if (paso === "mudanza" || paso === "obra" || paso === "servicio") return marco(<FormPermiso tipo={paso} acc={acc} unidades={unidades} onVolver={() => setPaso("inicio")} onListo={r => { setHecho(r); }} />);

  return marco(<>
    <div style={card}>
      <div style={{ fontSize: 13, color: C.sub }}>Ingresaste como <b>{acc.email}</b></div>
      {!unidades.length && <div style={{ marginTop: 10, padding: 12, borderRadius: 10, background: C.errBg, color: C.err, fontSize: 14 }}>
        <b>Tu correo no está en el Registro de Copropietarios.</b> Para pedir permisos primero debes completar o actualizar el registro de tu unidad con este correo.
        <div style={{ marginTop: 10 }}><a href="https://com12norte.github.io/administracion-edificio/copropietario.html" target="_blank" rel="noreferrer" style={{ ...btn(true), display: "inline-flex", alignItems: "center", textDecoration: "none" }}>📇 Ir al Registro de Copropietarios</a></div>
        <div style={{ marginTop: 8, fontSize: 12, color: C.sub }}>Si ya te registraste con otro correo, entra con ese correo. Dudas: com12norte@gmail.com</div></div>}
    </div>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(230px,1fr))", gap: 12, marginBottom: 14 }}>
      {[["mudanza", "🚚", "Mudanza", "Entrada o salida de muebles. Indica fecha, horario y empresa."], ["obra", "🛠️", "Arreglo, modificación u obra", "Trabajos en tu unidad: eléctricos, agua, ventanas, piso u otros."], ["servicio", "📡", "Instalación de servicios", "Internet, TV, telefonía, luz, agua o gas: empresa, técnicos y horario."]].map(([k, ic, t, d]) =>
        <button key={k} onClick={() => unidades.some(u => u.alDia !== false) ? setPaso(k) : setAvisoReg(t)} style={{ ...card, marginBottom: 0, textAlign: "left", cursor: "pointer", fontFamily: "inherit" }}>
          <div style={{ fontSize: 26 }}>{ic}</div><div style={{ fontWeight: 700, fontSize: 16, margin: "6px 0 4px" }}>{t}</div><div style={{ fontSize: 13, color: C.sub }}>{d}</div>
        </button>)}
    </div>
    {avisoReg && <div role="alert" style={{ ...card, background: C.errBg, borderColor: "#FDA29B", color: C.err }}>
      <b>Para solicitar «{avisoReg}» primero debes tener al día el Registro de Copropietarios.</b>
      {unidades.length ? <div style={{ fontSize: 14, marginTop: 6, color: "#344054" }}>El registro de tu unidad no está actualizado para este año. Actualízalo (toma unos minutos) y luego vuelve a pedir el permiso.</div> : <div style={{ fontSize: 14, marginTop: 6, color: "#344054" }}>Tu correo <b>{acc.email}</b> no figura en el registro de ninguna unidad. Completa o actualiza el registro de tu unidad con este correo y luego vuelve a pedir el permiso. Si ya te registraste con otro correo, entra con ese.</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}><a href="https://com12norte.github.io/administracion-edificio/copropietario.html" target="_blank" rel="noreferrer" style={{ ...btn(true), display: "inline-flex", alignItems: "center", textDecoration: "none" }}>📇 Ir al Registro de Copropietarios</a><button style={btn(false)} onClick={() => setAvisoReg("")}>Cerrar</button></div>
    </div>}
    <div style={card}>
      <div style={{ fontWeight: 700, marginBottom: 8 }}>Mis solicitudes</div>
      {!mis.length ? <div style={{ fontSize: 14, color: C.sub }}>Aún no tienes solicitudes.</div> :
        mis.map(p => <div key={p.codigo} style={{ borderTop: "1px solid " + C.line, padding: "10px 0", display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          <div style={{ flex: "1 1 220px" }}><b>{TIPOS[p.tipo]}</b> · {p.direccion} {p.depto}<div style={{ fontSize: 12, color: C.sub }}>{p.codigo} · {p.tipo === "mudanza" ? fCl(p.datos.fecha) + " " + p.datos.horaDesde + "–" + p.datos.horaHasta : fCl(p.datos.fechaInicio) + " al " + fCl(p.datos.fechaTermino)}{p.confirmacionDueno && p.confirmacionDueno.estado === "pendiente" ? " · esperando confirmación del propietario" : ""}</div>
            {p.motivo && <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>Administración: {p.motivo}</div>}</div>
          <span style={chip(EST[p.estado][1], EST[p.estado][2])}>{EST[p.estado][0]}</span>
          <button style={btn(false, { minHeight: 34, fontSize: 13 })} onClick={() => abrirDoc(() => post(API, { accion: "declaracion", email: acc.email, sesion: acc.sesion, codigo: p.codigo }), e => alert(e))}>📄 Comprobante</button>
        </div>)}
    </div>
  </>);
}

function FormPermiso({ tipo, acc, unidades, onVolver, onListo }) {
  const [u, setU] = useState(unidades.length === 1 ? 0 : -1);
  const [dir, setDir] = useState(""), [dep, setDep] = useState("");
  const [nombre, setNombre] = useState(""), [rut, setRut] = useState(""), [tel, setTel] = useState("");
  const [d, setD] = useState(tipo === "servicio" ? { servicios: [], detalle: "", empresa: "", orden: "", tecnicos: "", patente: "", fechaInicio: "", fechaTermino: "", horaDesde: "09:00", horaHasta: "13:00", espacios: [], perforaciones: "", cableComun: "", retiro: "", corte: "", descripcion: "" } : tipo === "mudanza" ? { movimiento: "entrada", fecha: "", horaDesde: "08:30", horaHasta: "13:00", empresa: "", residenteNombre: "", relacion: "", bodega: "", estacionamiento: "", notas: "" }
    : { calidad: "", afectaComun: "", afectaVecinos: "", descripcion: "", fechaInicio: "", fechaTermino: "", ejecutor: "", especialidades: { electrica: "", agua: "", ventanas: "", piso: "", otros: "" } });
  const [detalle, setDetalle] = useState(false);
  const [fotos, setFotos] = useState([]), [carnet, setCarnet] = useState([]);
  const [pideCarnet, setPideCarnet] = useState(!unidades.length);
  const [acepta, setAcepta] = useState(false), [err, setErr] = useState(""), [env, setEnv] = useState(false), [firma, setFirma] = useState("");
  const s = (k, v) => setD(x => ({ ...x, [k]: v }));
  const [ocupada, setOcupada] = useState(false);
  useEffect(() => { if (tipo !== "mudanza" || !esSabado(d.fecha)) { setOcupada(false); return; }
    post(API, { accion: "fecha_libre", email: acc.email, sesion: acc.sesion, fecha: d.fecha }).then(r => setOcupada(r.ok && r.libre === false)); }, [d.fecha]);
  const errFecha = tipo !== "mudanza" || !d.fecha ? "" : !esSabado(d.fecha) ? "Las mudanzas solo se pueden realizar los sábados." : d.fecha < minMudanza() ? "Debe ser con al menos 7 días de anticipación (desde el " + fCl(minMudanza()) + ")." : ocupada ? "Ese sábado ya tiene una mudanza autorizada. Elige otro." : !(d.horaDesde >= "08:30" && d.horaHasta <= "18:00" && d.horaDesde < d.horaHasta) ? "El horario permitido es de 08:30 a 18:00 hrs." : "";
  const unidad = u >= 0 ? unidades[u] : { direccion: dir, depto: dep };
  const sino = k => <div style={{ display: "flex", gap: 8 }}>{["si", "no"].map(v => <button type="button" key={v} onClick={() => s(k, v)} aria-pressed={d[k] === v} style={btn(d[k] === v, { minWidth: 72 })}>{v === "si" ? "Sí" : "No"}</button>)}</div>;
  const agregar = async (files, clase, set, max) => {
    setErr("");
    try { const n = []; for (const f of [...files].slice(0, max)) n.push(await leerArchivo(f, clase)); set(x => [...x, ...n].slice(0, max)); }
    catch (e) { setErr(e.message); }
  };
  const enviar = async () => {
    setErr("");
    if (!unidad.direccion || !unidad.depto) return setErr("Indica la unidad.");
    if (!nombre.trim() || rut.replace(/[^0-9K]/gi, "").length < 7) return setErr("Completa tu nombre y RUT.");
    if (tipo === "mudanza" && (!d.fecha || errFecha)) return setErr(errFecha || "Indica la fecha de la mudanza.");
    if (tipo === "servicio") {
      if (!d.servicios.length) return setErr("Marca qué servicio se instalará.");
      if (!d.empresa.trim() || !d.tecnicos.trim()) return setErr("Indica la empresa y el personal que ingresará.");
      if (!d.fechaInicio || !d.fechaTermino || d.fechaTermino < d.fechaInicio) return setErr("Revisa las fechas de la instalación.");
      if (!(d.horaDesde < d.horaHasta)) return setErr("Revisa el horario de la instalación.");
      if (!d.perforaciones || !d.cableComun || !d.retiro || !d.corte) return setErr("Responde las preguntas sí/no.");
    }
    if (!acepta) return setErr("Debes aceptar la declaración de responsabilidad.");
    if (!firma) return setErr("Firma la declaración en el recuadro.");
    if (pideCarnet && carnet.length < 1) return setErr("Adjunta la foto de tu carnet por ambos lados.");
    if ([...fotos, ...carnet].reduce((s, a) => s + String(a.b64).length, 0) > 4000000) return setErr("Los archivos adjuntos pesan más de 3 MB en total. Quita algún PDF o foto.");
    setEnv(true);
    const r = await post(API, { accion: "crear", email: acc.email, sesion: acc.sesion, tipo, direccion: unidad.direccion, depto: unidad.depto, nombre: nombre.trim(), rut, telefono: tel.trim(), datos: d, acepta: true, archivos: [...fotos, ...carnet, { nombre: "firma.png", mime: "image/png", clase: "firma", b64: firma }] });
    setEnv(false);
    if (r.pideCarnet) { setPideCarnet(true); return setErr(r.error); }
    if (r.noRegistro) return setErr(r.error + " Registro: https://com12norte.github.io/administracion-edificio/copropietario.html");
    if (!r.ok) return setErr(r.error || "No se pudo enviar.");
    onListo(r);
  };
  const thumbs = (arr, set) => <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>{arr.map((a, i) => <div key={i} style={{ position: "relative" }}>
    {a.mime === "application/pdf" ? <div style={{ width: 72, height: 72, borderRadius: 8, background: "#F2F4F7", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12 }}>PDF</div> : <img alt={a.nombre} src={"data:" + a.mime + ";base64," + a.b64} style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8 }} />}
    <button type="button" aria-label="Quitar" onClick={() => set(x => x.filter((_, j) => j !== i))} style={{ position: "absolute", top: -6, right: -6, width: 22, height: 22, borderRadius: 11, border: 0, background: C.err, color: "#fff", cursor: "pointer" }}>×</button></div>)}</div>;

  return <>
    <button style={btn(false, { marginBottom: 12 })} onClick={onVolver}>← Volver</button>
    <div style={card}>
      <h2 style={{ margin: "0 0 12px", fontSize: 18 }}>{ICONO[tipo] + " " + (tipo === "mudanza" ? "Solicitud de mudanza" : TIPOS[tipo])}</h2>
      <Campo t="Unidad">
        {unidades.length ? <select style={inp} value={u} onChange={e => setU(+e.target.value)}><option value={-1}>— Elige tu unidad —</option>{unidades.map((x, i) => <option key={i} value={i}>{x.direccion} · {x.depto} ({x.rol})</option>)}</select>
          : <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 8 }}><input style={inp} placeholder="Dirección (ej. 12 Norte 1052)" value={dir} onChange={e => setDir(e.target.value)} /><input style={inp} placeholder="Depto (ej. A1)" value={dep} onChange={e => setDep(e.target.value.toUpperCase())} /></div>}
      </Campo>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: "0 12px" }}>
        <Campo t="Tu nombre completo"><input style={inp} value={nombre} onChange={e => setNombre(e.target.value)} /></Campo>
        <Campo t="Tu RUT"><input style={inp} value={rut} onChange={e => setRut(fmtRut(e.target.value))} placeholder="12.345.678-9" /></Campo>
        <Campo t="Teléfono"><input style={inp} value={tel} onChange={e => setTel(e.target.value)} placeholder="+56 9 …" /></Campo>
      </div>
    </div>

    <div style={{ ...card, background: "#EFF8FF", borderColor: "#B2DDFF" }}>
      <div style={{ fontWeight: 700, color: "#175CD3", marginBottom: 4 }}>🕘 Horarios permitidos (Reglamento Interno)</div>
      <div style={{ fontSize: 14, color: "#1D2939" }}>{HORARIO[tipo]}</div>
      {tipo === "mudanza" && <div style={{ fontSize: 14, color: "#1D2939", marginTop: 6 }}>🚚 Camionetas y camiones no pueden entrar a los estacionamientos: deben quedar en la calle, sin bloquear accesos ni portones.</div>}
      <div style={{ marginTop: 10, fontSize: 13, color: C.err, fontWeight: 700 }}>Multas si no se cumple (Reglamento de Copropiedad):</div>
      <ul style={{ margin: "4px 0 0", paddingLeft: 18, fontSize: 13, color: "#1D2939" }}>{MULTAS[tipo].map(([t, m]) => <li key={t} style={{ marginBottom: 3 }}>{t}: <b style={{ color: C.err }}>{m}</b></li>)}</ul>
      <div style={{ fontSize: 12, color: C.sub, marginTop: 4 }}>{MULTA_NOTA}</div>
    </div>
    {tipo === "servicio" ? <div style={card}>
      <Campo t="¿Qué servicio se instalará? (puedes marcar más de uno)"><div style={{ display: "grid", gap: 6 }}>{SERVICIOS.map(([k, tt]) => <label key={k} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}><input type="checkbox" checked={d.servicios.includes(k)} onChange={e => s("servicios", e.target.checked ? [...d.servicios, k] : d.servicios.filter(x => x !== k))} /> {tt}</label>)}</div></Campo>
      <Campo t="Detalle (ej. fibra óptica 600 Mb, aumento de potencia, remarcador)"><input style={inp} value={d.detalle} onChange={e => s("detalle", e.target.value)} /></Campo>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: "0 12px" }}>
        <Campo t="Empresa"><input style={inp} value={d.empresa} onChange={e => s("empresa", e.target.value)} placeholder="Movistar, Entel, Chilquinta, Esval…" /></Campo>
        <Campo t="N° de orden o visita (si lo tienes)"><input style={inp} value={d.orden} onChange={e => s("orden", e.target.value)} /></Campo>
      </div>
      <Campo t="Personal que ingresará a la torre" ayuda="Nombre de cada técnico (y RUT si lo tienes). Se informa a conserjería y a los vecinos de tu torre."><textarea style={{ ...inp, minHeight: 60 }} value={d.tecnicos} onChange={e => s("tecnicos", e.target.value)} placeholder="Ej.: Juan Soto, técnico Movistar" /></Campo>
      <Campo t="Patente del vehículo (opcional)"><input style={inp} value={d.patente} onChange={e => s("patente", e.target.value.toUpperCase())} /></Campo>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(140px,1fr))", gap: "0 12px" }}>
        <Campo t="Desde el día"><input style={inp} type="date" value={d.fechaInicio} onChange={e => s("fechaInicio", e.target.value)} /></Campo>
        <Campo t="Hasta el día"><input style={inp} type="date" min={d.fechaInicio} value={d.fechaTermino} onChange={e => s("fechaTermino", e.target.value)} /></Campo>
        <Campo t="Hora de ingreso"><input style={inp} type="time" min="09:00" max="18:00" value={d.horaDesde} onChange={e => s("horaDesde", e.target.value)} /></Campo>
        <Campo t="Hora de salida"><input style={inp} type="time" min="09:00" max="18:00" value={d.horaHasta} onChange={e => s("horaHasta", e.target.value)} /></Campo>
      </div>
      <Campo t="Espacios comunes que necesitará usar"><div style={{ display: "grid", gap: 6 }}>{ESPACIOS.map(([k, tt]) => <label key={k} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14 }}><input type="checkbox" checked={d.espacios.includes(k)} onChange={e => s("espacios", e.target.checked ? [...d.espacios, k] : d.espacios.filter(x => x !== k))} /> {tt}</label>)}</div></Campo>
      <Campo t="¿Habrá perforaciones?">{sino("perforaciones")}</Campo>
      <Campo t="¿Se pasará cable nuevo por espacios comunes?">{sino("cableComun")}</Campo>
      <Campo t="¿Se retira una instalación antigua?">{sino("retiro")}</Campo>
      <Campo t="¿Será necesario cortar la luz, el agua u otro servicio a otras unidades?">{sino("corte")}</Campo>
      <Campo t="Comentarios (opcional)"><textarea style={{ ...inp, minHeight: 70 }} value={d.descripcion} onChange={e => s("descripcion", e.target.value)} placeholder="Dónde irá la instalación, por dónde pasará el cable, etc." /></Campo>
      <Campo t="Fotos (orden de trabajo o lugar de la instalación, hasta 4)" ayuda="Se achican automáticamente.">
        <input type="file" accept="image/*" multiple onChange={e => { agregar(e.target.files, "foto", setFotos, 4); e.target.value = ""; }} />{thumbs(fotos, setFotos)}
      </Campo>
    </div> : tipo === "mudanza" ? <div style={card}>
      <Campo t="Tipo de movimiento"><div style={{ display: "flex", gap: 8 }}>{[["entrada", "Entrada (llega)"], ["salida", "Salida (se va)"]].map(([k, t]) => <button type="button" key={k} aria-pressed={d.movimiento === k} onClick={() => s("movimiento", k)} style={btn(d.movimiento === k)}>{t}</button>)}</div></Campo>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: "0 12px" }}>
        <Campo t="Fecha (sábado)"><input style={inp} type="date" min={minMudanza()} value={d.fecha} onChange={e => s("fecha", e.target.value)} /></Campo>
        <Campo t="Desde"><input style={inp} type="time" min="08:30" max="18:00" value={d.horaDesde} onChange={e => s("horaDesde", e.target.value)} /></Campo>
        <Campo t="Hasta"><input style={inp} type="time" min="08:30" max="18:00" value={d.horaHasta} onChange={e => s("horaHasta", e.target.value)} /></Campo>
      </div>
      {errFecha && <div style={{ fontSize: 13, color: C.err, marginTop: -4, marginBottom: 10, fontWeight: 600 }}>⚠️ {errFecha}</div>}
      <Campo t="Empresa de transporte (si aplica)"><input style={inp} value={d.empresa} onChange={e => s("empresa", e.target.value)} /></Campo>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(200px,1fr))", gap: "0 12px" }}>
        <Campo t="Residente que se muda (si no eres tú)"><input style={inp} value={d.residenteNombre} onChange={e => s("residenteNombre", e.target.value)} /></Campo>
        <Campo t="Relación con el propietario"><select style={inp} value={d.relacion} onChange={e => s("relacion", e.target.value)}><option value="">—</option><option>Propietario</option><option>Arrendatario</option><option>Familiar</option><option>Otro</option></select></Campo>
        <Campo t="Bodega N° (opcional)"><input style={inp} value={d.bodega} onChange={e => s("bodega", e.target.value)} /></Campo>
        <Campo t="Estacionamiento N° (opcional)"><input style={inp} value={d.estacionamiento} onChange={e => s("estacionamiento", e.target.value)} /></Campo>
      </div>
      <Campo t="Comentarios (opcional)"><textarea style={{ ...inp, minHeight: 70 }} value={d.notas} onChange={e => s("notas", e.target.value)} /></Campo>
    </div> : <div style={card}>
      <Campo t="Calidad de quien solicita"><select style={inp} value={d.calidad} onChange={e => s("calidad", e.target.value)}><option value="">—</option><option>Dueño</option><option>Arrendatario</option><option>Ocupante</option></select></Campo>
      <Campo t="¿El arreglo o modificación afecta algún espacio común?">{sino("afectaComun")}</Campo>
      <Campo t="¿Se puede ver afectado algún otro copropietario (ruido, cortes, filtraciones)?">{sino("afectaVecinos")}</Campo>
      <Campo t="Descripción del trabajo"><textarea style={{ ...inp, minHeight: 100 }} value={d.descripcion} onChange={e => s("descripcion", e.target.value)} placeholder="Qué se hará, dónde y con qué materiales" /></Campo>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(150px,1fr))", gap: "0 12px" }}>
        <Campo t="Fecha de inicio"><input style={inp} type="date" value={d.fechaInicio} onChange={e => s("fechaInicio", e.target.value)} /></Campo>
        <Campo t="Fecha de término"><input style={inp} type="date" min={d.fechaInicio} value={d.fechaTermino} onChange={e => s("fechaTermino", e.target.value)} /></Campo>
      </div>
      <Campo t="Quién ejecuta (empresa o maestro, opcional)"><input style={inp} value={d.ejecutor} onChange={e => s("ejecutor", e.target.value)} /></Campo>
      <button type="button" style={btn(false, { marginBottom: 10 })} onClick={() => setDetalle(v => !v)}>{detalle ? "▾" : "▸"} Detalle por especialidad (obras más grandes)</button>
      {detalle && [["electrica", "Obras eléctricas"], ["agua", "Sistema de agua"], ["ventanas", "Ventanas"], ["piso", "Piso"], ["otros", "Otros trabajos"]].map(([k, t]) =>
        <Campo key={k} t={t}><textarea style={{ ...inp, minHeight: 56 }} value={d.especialidades[k]} onChange={e => setD(x => ({ ...x, especialidades: { ...x.especialidades, [k]: e.target.value } }))} /></Campo>)}
      <Campo t="Fotos del lugar o del trabajo (hasta 4)" ayuda="Se achican automáticamente.">
        <input type="file" accept="image/*" multiple onChange={e => { agregar(e.target.files, "foto", setFotos, 4); e.target.value = ""; }} />{thumbs(fotos, setFotos)}
      </Campo>
    </div>}

    {pideCarnet && <div style={{ ...card, borderColor: "#FEC84B", background: C.warnBg }}>
      <div style={{ fontWeight: 700, color: C.warn, marginBottom: 6 }}>Foto de tu carnet</div>
      <div style={{ fontSize: 13, color: C.sub, marginBottom: 8 }}>No pudimos verificar tu identidad con el Registro de Copropietarios. Adjunta tu carnet por ambos lados (foto o PDF). Solo lo verá la administración.</div>
      <input type="file" accept="image/*,application/pdf" multiple onChange={e => { agregar(e.target.files, "carnet", setCarnet, 2); e.target.value = ""; }} />{thumbs(carnet, setCarnet)}
    </div>}

    <div style={card}>
      <div style={{ fontWeight: 700, marginBottom: 6 }}>Declaración de responsabilidad</div>
      <p style={{ fontSize: 13, color: "#344054", lineHeight: 1.55, marginTop: 0 }}>{DECL[tipo]}</p>
      <label style={{ display: "flex", gap: 10, alignItems: "flex-start", fontSize: 14, cursor: "pointer" }}><input type="checkbox" checked={acepta} onChange={e => setAcepta(e.target.checked)} style={{ width: 20, height: 20, marginTop: 1 }} />Leí y acepto la declaración. Entiendo que si no soy el propietario, el propietario deberá confirmar esta solicitud.</label>
      <Firma onChange={setFirma} nombre={nombre} />
    </div>
    {err && <div style={{ ...card, background: C.errBg, color: C.err, borderColor: "transparent" }}>{err}</div>}
    <button style={btn(true, { width: "100%", minHeight: 48, fontSize: 15 })} disabled={env} onClick={enviar}>{env ? "Enviando…" : "Enviar solicitud"}</button>
  </>;
}

// ═════════════════════════════ ADMINISTRACIÓN ═════════════════════════════
const DOCS = [
  ["Formulario de mudanza (Word)", "1-31fpcELbIFc4i0QkBWBiHSki64AtfnC"],
  ["Formulario de arreglo o modificación (Word)", "1dfMz3Ixcbn8hz4cS-V4JchzGGb5wli86"],
  ["Formulario de obra (Word)", "1o9bvW4-nHXRdyLDAWKwCs56AE9yDM8RJ"],
];
const URL_PUBLICA = "https://condoadmin-rouge.vercel.app/?permisos";

// Sube a Drive (como PDF) las copias que aún no están archivadas
async function sincronizarDrive(llamar, getIdToken, setDrive) {
  const r = await llamar({ accion: "pendientes_drive" });
  if (!r.ok || !r.pendientes || !r.pendientes.length) { setDrive(d => ({ ...d, pendientes: 0, corriendo: false })); return; }
  setDrive({ pendientes: r.pendientes.length, hechos: 0, error: "", corriendo: true });
  let hechos = 0;
  for (const x of r.pendientes) {
    try {
      const a = await llamar({ accion: "archivo", fid: x.fid }); if (!a.ok) throw new Error(a.error);
      const g = await (await fetch(GAS_ARCHIVO, { method: "POST", body: JSON.stringify({ accion: "archivo_pdf", clave: await getIdToken(), carpeta: x.carpeta, anio: x.anio, nombre: x.nombre, html: b64Texto(a.b64) }) })).json();
      const res = g && g.resultado;
      if (!g.ok || !res || !res.url) throw new Error((res && res.error) || g.error || "Apps Script no respondió");
      await llamar({ accion: "marcar_drive", tipo: x.tipo, pid: x.pid, fid: x.fid, url: res.url });
      hechos++; setDrive(d => ({ ...d, hechos }));
    } catch (e) {
      const m = String(e.message || e);
      setDrive(d => ({ ...d, corriendo: false, error: /no reconocido|tipo no reconocido/.test(m) ? "Falta actualizar el código de Apps Script para guardar en Drive." : m }));
      return;
    }
  }
  setDrive(d => ({ ...d, corriendo: false, pendientes: 0 }));
}

const GRAV = { leve: "Leve · 1 UTM", grave: "Grave · 2 UTM", gravisima: "Gravísima · 3 UTM", reincidencia: "Reincidencia · 6 UTM" };
const gravDe = txt => /gravísima/.test(txt) ? "gravisima" : /grave/.test(txt) ? "grave" : "leve";
const EST_MULTA = { pendiente: ["Por cargar", C.warn, C.warnBg], cargada: ["Cargada al gasto común", C.ok, C.okBg], anulada: ["Anulada", C.sub, "#F2F4F7"] };
const verDoc = (llamar, fid, showToast) => abrirDoc(async () => { const r = await llamar({ accion: "archivo", fid }); return r.ok ? { ok: true, html: b64Texto(r.b64) } : r; }, e => showToast(e, "error"));

function ListaMultas({ llamar, showToast }) {
  const [d, setD] = useState(null), [fil, setFil] = useState("pendiente");
  const cargar = async () => { const r = await llamar({ accion: "multas_listar" }); setD(r.ok ? r : { multas: [], error: r.error }); };
  useEffect(() => { cargar(); }, []);
  if (!d) return <div style={card}>Cargando…</div>;
  const cambiar = async (m, estado) => { let nota = ""; if (estado === "anulada") { nota = window.prompt("¿Por qué se anula la multa?") || ""; if (!nota.trim()) return; }
    const r = await llamar({ accion: "multa_estado", id: m.id, estado, nota }); if (!r.ok) return showToast(r.error || "No se pudo", "error"); showToast("Multa actualizada", "success"); cargar(); };
  const vis = d.multas.filter(m => fil === "todas" || m.estado === fil);
  const total = d.multas.filter(m => m.estado === "pendiente").reduce((s, m) => s + (m.pesos || 0), 0);
  return <div>
    {d.error && <div style={{ ...card, background: C.errBg, color: C.err }}>{d.error}</div>}
    <div style={card}><b>Multas por cargar al gasto común:</b> {d.multas.filter(m => m.estado === "pendiente").length} · ${total.toLocaleString("es-CL")}
      <div style={{ fontSize: 12, color: C.sub }}>Montos según la UTM de {d.utmMes || "este mes"}. Las multas se registran desde la ficha de cada solicitud (⚠️ Registrar infracción).</div></div>
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
      {[["pendiente", "Por cargar"], ["cargada", "Cargadas"], ["anulada", "Anuladas"], ["todas", "Todas"]].map(([k, tt]) => <button key={k} aria-pressed={fil === k} onClick={() => setFil(k)} style={btn(fil === k, { minHeight: 36, borderRadius: 999, fontSize: 13 })}>{tt}</button>)}
    </div>
    {!vis.length ? <div style={{ ...card, color: C.sub, textAlign: "center" }}>No hay multas en esta vista.</div> : vis.map(m => { const acta = (m.archivos || []).find(a => a.clase === "acta"); return <div key={m.id} style={card}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <div style={{ flex: "1 1 260px", minWidth: 0 }}><b>{m.direccion} · {m.depto}</b> — {m.falta}
          <div style={{ fontSize: 12, color: C.sub }}>{m.id} · {fCl(m.fecha)} · {GRAV[m.gravedad]} · ${Number(m.pesos || 0).toLocaleString("es-CL")} · permiso {m.codigoPermiso}</div></div>
        <span style={chip(EST_MULTA[m.estado][1], EST_MULTA[m.estado][2])}>{EST_MULTA[m.estado][0]}</span>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
        {acta && <button style={btn(false, { minHeight: 36, fontSize: 13 })} onClick={() => verDoc(llamar, acta.id, showToast)}>📄 Ver acta</button>}
        {acta && acta.drive && <a href={acta.drive} target="_blank" rel="noreferrer" style={{ ...btn(false, { minHeight: 36, fontSize: 13 }), display: "inline-flex", alignItems: "center", textDecoration: "none" }}>☁️ En Drive</a>}
        {m.estado === "pendiente" && <button style={btn(true, { minHeight: 36, fontSize: 13 })} onClick={() => cambiar(m, "cargada")}>✓ Marcar cargada al gasto común</button>}
        {m.estado !== "anulada" && <button style={btn(false, { minHeight: 36, fontSize: 13, color: C.err })} onClick={() => cambiar(m, "anulada")}>Anular</button>}
        {m.estado !== "pendiente" && <button style={btn(false, { minHeight: 36, fontSize: 13 })} onClick={() => cambiar(m, "pendiente")}>Volver a por cargar</button>}
      </div>
    </div>; })}
  </div>;
}

function RegistrarInfraccion({ p, llamar, showToast, alGuardar }) {
  const [abierto, setAbierto] = useState(false), [falta, setFalta] = useState(""), [otra, setOtra] = useState(""), [grav, setGrav] = useState("leve"), [reinc, setReinc] = useState(false), [nota, setNota] = useState(""), [fotos, setFotos] = useState([]), [env, setEnv] = useState(false);
  const opciones = MULTAS[p.tipo] || [];
  const elegir = v => { setFalta(v); const o = opciones.find(x => x[0] === v); if (o) setGrav(gravDe(o[1])); };
  const enviar = async () => {
    const f = falta === "__otra" ? otra.trim() : falta;
    if (!f) return showToast("Elige o escribe la infracción", "error");
    if (!await confirmar("Se registrará la multa y se enviará el acta por correo al responsable" + (p.confirmacionDueno && p.confirmacionDueno.requerida ? " y al propietario" : "") + ". ¿Continuar?")) return;
    setEnv(true);
    const r = await llamar({ accion: "multa_crear", permisoId: p.id, falta: f, gravedad: reinc ? "reincidencia" : grav, nota, fotos });
    setEnv(false);
    if (!r.ok) return showToast(r.error || "No se pudo registrar", "error");
    showToast("Infracción registrada y notificada (" + r.notificados + " correo" + (r.notificados === 1 ? "" : "s") + ")", "success");
    setAbierto(false); setFalta(""); setOtra(""); setNota(""); setFotos([]); setReinc(false); alGuardar && alGuardar();
  };
  return <div style={card}>
    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <div style={{ fontWeight: 700, flex: 1 }}>⚠️ Infracciones{(p.multas || []).length ? " (" + p.multas.length + ")" : ""}</div>
      {!abierto && <button style={btn(false, { color: C.err })} onClick={() => setAbierto(true)}>⚠️ Registrar infracción</button>}
    </div>
    {(p.multas || []).length > 0 && <div style={{ fontSize: 13, color: C.sub, marginTop: 4 }}>Multas registradas: {p.multas.join(", ")}. Revísalas en la pestaña Multas.</div>}
    {abierto && <div style={{ marginTop: 10, display: "grid", gap: 10 }}>
      <label style={{ fontSize: 14 }}>Infracción<select value={falta} onChange={e => elegir(e.target.value)} style={{ display: "block", width: "100%", minHeight: 42, marginTop: 4, borderRadius: 10, border: "1px solid #D0D5DD", padding: "0 10px", fontSize: 14 }}>
        <option value="">Elige…</option>{opciones.map(o => <option key={o[0]} value={o[0]}>{o[0]} ({o[1].split(":")[0]})</option>)}<option value="__otra">Otra infracción al Reglamento…</option></select></label>
      {falta === "__otra" && <input value={otra} onChange={e => setOtra(e.target.value)} placeholder="Describe la infracción" style={{ minHeight: 42, borderRadius: 10, border: "1px solid #D0D5DD", padding: "0 10px", fontSize: 14 }} />}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{["leve", "grave", "gravisima"].map(k => <button key={k} type="button" aria-pressed={!reinc && grav === k} onClick={() => { setGrav(k); setReinc(false); }} style={btn(!reinc && grav === k, { minHeight: 36, fontSize: 13 })}>{GRAV[k]}</button>)}
        <button type="button" aria-pressed={reinc} onClick={() => setReinc(!reinc)} style={btn(reinc, { minHeight: 36, fontSize: 13 })}>{GRAV.reincidencia}</button></div>
      <textarea value={nota} onChange={e => setNota(e.target.value)} rows={3} placeholder="Qué pasó, cuándo y quién lo constató" style={{ borderRadius: 10, border: "1px solid #D0D5DD", padding: 10, fontSize: 14, fontFamily: "inherit" }} />
      <label style={{ fontSize: 14 }}>Fotos de evidencia (hasta 4)<input type="file" accept="image/*" multiple onChange={async e => { try { const l = await Promise.all([...e.target.files].slice(0, 4).map(f => leerArchivo(f, "evidencia"))); setFotos(l); } catch (x) { showToast(x.message, "error"); } }} style={{ display: "block", marginTop: 4 }} /></label>
      {fotos.length > 0 && <div style={{ fontSize: 12, color: C.sub }}>{fotos.length} foto(s) lista(s)</div>}
      <div style={{ display: "flex", gap: 8 }}><button style={btn(true, { background: C.err })} disabled={env} onClick={enviar}>{env ? "Registrando…" : "Registrar y notificar"}</button><button style={btn(false)} onClick={() => setAbierto(false)}>Cancelar</button></div>
      <div style={{ fontSize: 12, color: C.sub }}>Se genera un acta con la infracción, la multa, las fotos y el enlace a la declaración firmada. Se envía por correo y queda en Multas por cargar al gasto común.</div>
    </div>}
  </div>;
}

export function PermisosAdmin({ showToast, getIdToken, mob }) {
  const [lista, setLista] = useState(null), [rol, setRol] = useState(""), [err, setErr] = useState("");
  const [drive, setDrive] = useState({ pendientes: 0, hechos: 0, error: "", corriendo: false }), [generando, setGenerando] = useState(false);
  const [fil, setFil] = useState("recibida"), [abierto, setAbierto] = useState(null), [tab, setTab] = useState("solicitudes");
  const llamar = async b => post(API, { ...b, idToken: await getIdToken() });
  const cargar = async () => { setErr(""); const r = await llamar({ accion: "listar" }); if (!r.ok) { setErr(r.error || "Error"); setLista([]); return; } setLista(r.permisos); setRol(r.rol); };
  useEffect(() => { cargar(); }, []);
  useEffect(() => { if (rol === "admin") sincronizarDrive(llamar, getIdToken, setDrive); }, [rol]);
  const generarCopias = async () => { setGenerando(true); const r = await llamar({ accion: "generar_copias" }); setGenerando(false);
    if (!r.ok) return showToast(r.error || "No se pudo", "error"); showToast(r.generadas ? r.generadas + " copia(s) generada(s)" : "No faltaban copias", "success"); await cargar(); sincronizarDrive(llamar, getIdToken, setDrive); };
  if (!lista) return <div style={card}>Cargando…</div>;
  const n = k => lista.filter(p => p.estado === k).length;
  const pendDueno = p => p.confirmacionDueno && p.confirmacionDueno.requerida && p.confirmacionDueno.estado !== "confirmada";

  if (rol === "conserje") return <div>
    <div style={card}><div style={{ fontWeight: 700, fontSize: 16 }}>Autorizadas para hoy ({fCl(hoyIso())})</div><div style={{ fontSize: 13, color: C.sub }}>Mudanzas y trabajos que la administración autorizó para hoy.</div></div>
    {!lista.length ? <div style={card}>No hay mudanzas ni trabajos autorizados para hoy.</div> : lista.map(p => <div key={p.id} style={card}>
      <b>{p.tipo === "mudanza" ? "🚚 Mudanza " + (p.datos.movimiento === "salida" ? "(salida)" : "(entrada)") : p.tipo === "servicio" ? "📡 Instalación de servicios" : "🛠️ Trabajo"}</b> · {p.direccion} {p.depto}
      {p.tipo === "servicio" ? <div style={{ fontSize: 14, marginTop: 4 }}><b>{p.datos.empresa}</b> · {p.datos.horaDesde}–{p.datos.horaHasta} hrs{p.datos.patente ? " · vehículo " + p.datos.patente : ""}<div>Personal: {p.datos.tecnicos}</div>{(p.datos.espacios || []).length > 0 && <div style={{ color: C.sub }}>Usará: {etq(p.datos.espacios, ESPACIOS)}</div>}</div> :
      <div style={{ fontSize: 14, marginTop: 4 }}>{p.solicitante.nombre}{p.tipo === "mudanza" ? " · " + p.datos.horaDesde + "–" + p.datos.horaHasta + " hrs" + (p.datos.empresa ? " · " + p.datos.empresa : "") : " · " + (p.datos.ejecutor || "") + " · hasta " + fCl(p.datos.fechaTermino)}</div>}
    </div>)}
  </div>;

  const vis = lista.filter(p => fil === "todas" || p.estado === fil);
  return <div>
    {err && <div style={{ ...card, background: C.errBg, color: C.err }}>{err}</div>}
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
      {[["solicitudes", "Solicitudes"], ["multas", "Multas"], ["documentos", "Documentos"]].map(([k, t]) => <button key={k} style={btn(tab === k)} onClick={() => setTab(k)}>{t}</button>)}
      <button style={btn(false)} disabled={generando} onClick={generarCopias}>{generando ? "Generando…" : "🗂️ Generar copias faltantes"}</button>
      <button style={btn(false, { marginLeft: "auto" })} onClick={() => { navigator.clipboard && navigator.clipboard.writeText(URL_PUBLICA); showToast("Link para residentes copiado", "success"); }}>🔗 Copiar link para residentes</button>
      <button style={btn(false)} onClick={cargar}>↻</button>
    </div>
    {(drive.corriendo || drive.error) && <div style={{ ...card, background: drive.error ? C.warnBg : "#EEF4FF", color: drive.error ? C.warn : "#1E3A5F", fontSize: 13 }}>
      {drive.error ? "☁️ No se pudo guardar en Drive: " + drive.error : "☁️ Guardando copias en Drive (CondoAdmin – Archivo)… " + drive.hechos + " de " + drive.pendientes}</div>}
    {tab === "multas" ? <ListaMultas llamar={llamar} showToast={showToast} /> : tab === "documentos" ? <div style={card}>
      <div style={{ fontWeight: 700, marginBottom: 8 }}>Formatos (Drive de com12norte)</div>
      {DOCS.map(([t, id]) => <div key={id} style={{ borderTop: "1px solid " + C.line, padding: "10px 0" }}><a href={"https://drive.google.com/file/d/" + id + "/view?authuser=com12norte@gmail.com"} target="_blank" rel="noreferrer" style={{ color: C.pri, fontWeight: 600 }}>{t}</a></div>)}
      <div style={{ fontSize: 12, color: C.sub, marginTop: 8 }}>Se abren con la cuenta com12norte@gmail.com. Los residentes ya no necesitan los Word: llenan el formulario en el link para residentes.</div>
    </div> : <>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
        {[["recibida", "Por revisar"], ["autorizada", "Autorizadas"], ["rechazada", "Rechazadas"], ["terminada", "Terminadas"], ["todas", "Todas"]].map(([k, t]) =>
          <button key={k} aria-pressed={fil === k} onClick={() => setFil(k)} style={{ ...btn(fil === k, { minHeight: 36, borderRadius: 999, fontSize: 13 }) }}>{t}{k !== "todas" ? " (" + n(k) + ")" : ""}</button>)}
      </div>
      {!vis.length ? <div style={{ ...card, color: C.sub, textAlign: "center" }}>No hay solicitudes en esta vista.</div> :
        <div style={{ ...card, padding: 0, overflow: "hidden" }}>{vis.map((p, i) => <div key={p.id} onClick={() => setAbierto(p.id)} style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", padding: "12px 14px", borderTop: i ? "1px solid " + C.line : 0, cursor: "pointer" }}>
          <div style={{ flex: "1 1 240px", minWidth: 0 }}>
            <div style={{ fontWeight: 600 }}>{ICONO[p.tipo] || "🛠️"} {p.direccion} · {p.depto} <span style={{ fontWeight: 400, color: C.sub }}>· {p.solicitante.nombre}</span></div>
            <div style={{ fontSize: 12, color: C.sub }}>{p.codigo} · {p.tipo === "mudanza" ? fCl(p.datos.fecha) + " " + p.datos.horaDesde + "–" + p.datos.horaHasta : fCl(p.datos.fechaInicio) + " al " + fCl(p.datos.fechaTermino)}</div>
          </div>
          {p.cruce && p.cruce.identidad === "verificada" ? <span style={chip(C.ok, C.okBg)}>✅ Identidad</span> : <span style={chip(C.warn, C.warnBg)}>⚠️ Identidad por verificar</span>}
          {p.cruce && !p.cruce.alDia && <span style={chip(C.warn, C.warnBg)}>⚠️ Registro no al día</span>}
          {pendDueno(p) && <span style={chip(C.warn, C.warnBg)}>⏳ Falta propietario</span>}
          <span style={chip(EST[p.estado][1], EST[p.estado][2])}>{EST[p.estado][0]}</span>
        </div>)}</div>}
    </>}
    {abierto && <DetallePermiso p={lista.find(x => x.id === abierto)} llamar={llamar} showToast={showToast} onClose={() => setAbierto(null)} alGuardar={cargar} />}
  </div>;
}

function DetallePermiso({ p, llamar, showToast, onClose, alGuardar }) {
  const [motivo, setMotivo] = useState(p.motivo || ""), [ocup, setOcup] = useState(false);
  const [vista, setVista] = useState(null), [avisar, setAvisar] = useState(true);
  const [ins, setIns] = useState({ momento: p.inspeccion && p.inspeccion.pre ? "post" : "pre", resultado: "sin_novedad", nota: "" }), [insFotos, setInsFotos] = useState([]);
  const d = p.datos || {}, c = p.cruce || {}, conf = p.confirmacionDueno || {};
  const ver = async a => { if (a.mime === "text/html") return abrirDoc(async () => { const r = await llamar({ accion: "archivo", fid: a.id }); return r.ok ? { ok: true, html: b64Texto(r.b64) } : r; }, e => showToast(e, "error")); setVista({ nombre: a.nombre, cargando: true }); const r = await llamar({ accion: "archivo", fid: a.id }); setVista(r.ok ? r : null); if (!r.ok) showToast(r.error || "No se pudo abrir", "error"); };
  const guardar = async extra => {
    setOcup(true); const r = await llamar({ accion: "actualizar", id: p.id, ...extra }); setOcup(false);
    if (!r.ok) return showToast(r.error || "No se guardó", "error");
    showToast("Guardado", "success"); await alGuardar(); onClose();
  };
  const fila = (t, v) => v ? <div style={{ display: "flex", flexWrap: "wrap", gap: "0 8px", padding: "4px 0", fontSize: 14 }}><div style={{ flex: "0 0 150px", color: C.sub }}>{t}</div><div style={{ flex: "1 1 180px", minWidth: 0, whiteSpace: "pre-wrap" }}>{v}</div></div> : null;
  const marca = (okv, t) => <div style={{ fontSize: 14, padding: "3px 0" }}>{okv ? "✅" : "⚠️"} {t}</div>;
  return <div role="dialog" aria-modal="true" style={{ position: "fixed", inset: 0, background: "rgba(16,24,40,.45)", zIndex: 1000, display: "flex", justifyContent: "center", alignItems: "flex-start", overflowY: "auto", padding: "24px 12px" }} onClick={onClose}>
    <div style={{ background: "#fff", borderRadius: 14, width: "100%", maxWidth: 760, padding: 18 }} onClick={e => e.stopPropagation()}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "flex-start", marginBottom: 10 }}>
        <div><div style={{ fontSize: 12, color: C.sub }}>{p.codigo} · ingresada {fCl(p.creado)}</div><h3 style={{ margin: "2px 0 0" }}>{TIPOS[p.tipo]} · {p.direccion} {p.depto}</h3></div>
        <button style={btn(false, { minHeight: 36 })} onClick={onClose}>Cerrar</button>
      </div>
      <div style={{ ...card, background: "#F8F9FB" }}>
        <div style={{ fontWeight: 700, marginBottom: 4 }}>Cruce con el Registro de Copropietarios</div>
        {marca(c.correo, c.correo ? "Correo registrado en la unidad" : "Correo NO registrado en la unidad")}
        {marca(c.rut === "coincide", c.rut === "coincide" ? "RUT coincide con el registro" : c.rut === "distinto" ? "RUT DISTINTO al del registro" : "El registro no tiene RUT para esta persona")}
        {marca(c.cedula, c.cedula ? "Cédula validada en el registro" : "Cédula no validada en el registro")}
        {marca(c.alDia, c.alDia ? "Registro " + new Date().getFullYear() + " al día" : "Registro de copropietarios NO al día" + (c.faltan && c.faltan.length ? " (faltan: " + c.faltan.join(", ") + ")" : ""))}
        <div style={{ fontSize: 14, padding: "3px 0" }}>👤 Rol: <b>{c.rol || "no registrado"}</b></div>
        {conf.requerida && <div style={{ fontSize: 14, padding: "3px 0" }}>{conf.estado === "confirmada" ? "✅ Propietario confirmó" : conf.estado === "sin_correo" ? "⚠️ El propietario no tiene correo registrado: contactarlo" : "⏳ Esperando confirmación del propietario (" + (conf.correo || "") + ")"}</div>}
      </div>
      <div style={card}>
        {fila("Solicitante", p.solicitante.nombre + " · " + p.solicitante.rut)}
        {fila("Contacto", p.solicitante.email + (p.solicitante.telefono ? " · " + p.solicitante.telefono : ""))}
        {p.tipo === "mudanza" ? <>
          {fila("Movimiento", d.movimiento === "salida" ? "Salida" : "Entrada")}
          {fila("Fecha y horario", fCl(d.fecha) + " · " + d.horaDesde + " a " + d.horaHasta + " hrs")}
          {fila("Empresa", d.empresa)}{fila("Residente que se muda", d.residenteNombre)}{fila("Relación", d.relacion)}
          {fila("Bodega / estac.", [d.bodega, d.estacionamiento].filter(Boolean).join(" / "))}{fila("Comentarios", d.notas)}
        </> : p.tipo === "servicio" ? <>
          {fila("Servicio", etq(d.servicios, SERVICIOS) + (d.detalle ? " · " + d.detalle : ""))}{fila("Empresa", d.empresa + (d.orden ? " · orden " + d.orden : ""))}
          {fila("Personal que ingresa", d.tecnicos)}{fila("Vehículo", d.patente)}
          {fila("Fechas y horario", fCl(d.fechaInicio) + " al " + fCl(d.fechaTermino) + " · " + d.horaDesde + " a " + d.horaHasta + " hrs")}
          {fila("Espacios comunes", etq(d.espacios, ESPACIOS) || "Ninguno")}
          {fila("Perforaciones", d.perforaciones === "si" ? "Sí" : "No")}{fila("Cable por espacios comunes", d.cableComun === "si" ? "Sí" : "No")}
          {fila("Retira instalación antigua", d.retiro === "si" ? "Sí" : "No")}{fila("Corta servicio a otras unidades", d.corte === "si" ? "⚠️ Sí" : "No")}{fila("Comentarios", d.descripcion)}
        </> : <>
          {fila("Calidad", d.calidad)}{fila("Afecta espacio común", d.afectaComun === "si" ? "Sí" : "No")}{fila("Afecta a vecinos", d.afectaVecinos === "si" ? "Sí" : "No")}
          {fila("Fechas", fCl(d.fechaInicio) + " al " + fCl(d.fechaTermino))}{fila("Ejecutor", d.ejecutor)}{fila("Descripción", d.descripcion)}
          {d.especialidades && Object.entries({ electrica: "Eléctrico", agua: "Agua", ventanas: "Ventanas", piso: "Piso", otros: "Otros" }).map(([k, t]) => <Fragmento key={k}>{fila(t, d.especialidades[k])}</Fragmento>)}
        </>}
        {fila("Declaración", "Aceptada el " + fCl(p.acepta && p.acepta.fecha))}
        <button style={btn(true, { marginTop: 8 })} onClick={() => abrirDoc(() => llamar({ accion: "declaracion", id: p.id }), e => showToast(e, "error"))}>📄 Ver declaración firmada</button>
      </div>
      {!!(p.archivos || []).length && <div style={card}>
        <div style={{ fontWeight: 700, marginBottom: 6 }}>Archivos</div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>{p.archivos.map(a => <button key={a.id} style={btn(false, { minHeight: 36, fontSize: 13 })} onClick={() => ver(a)}>{a.clase === "declaracion" ? "📄 Declaración " + ({ firmada: "firmada", autorizada: "autorizada", rechazada: "rechazada" }[a.etapa] || "") : a.clase === "firma" ? "✍️ Firma" : a.clase === "carnet" ? "🪪 Carnet" : a.clase === "inspeccion_pre" ? "🔍 Insp. previa" : a.clase === "inspeccion_post" ? "🔍 Insp. posterior" : "📷 Foto"} · {a.nombre}{a.drive ? " ☁️" : ""}</button>)}</div>
        {p.archivos.some(a => a.drive) && <div style={{ fontSize: 12, color: C.sub, marginTop: 6 }}>☁️ = copia guardada en Drive: {p.archivos.filter(a => a.drive).map(a => <a key={a.id} href={a.drive} target="_blank" rel="noreferrer" style={{ color: C.pri, marginRight: 8 }}>{a.nombre.replace(/\.html$/, ".pdf")}</a>)}</div>}
        {vista && <div style={{ marginTop: 10 }}>{vista.cargando ? "Abriendo…" : vista.mime === "application/pdf" ? <a href={"data:application/pdf;base64," + vista.b64} download={vista.nombre} style={{ color: C.pri }}>Descargar {vista.nombre}</a> : <img alt={vista.nombre} src={"data:" + vista.mime + ";base64," + vista.b64} style={{ maxWidth: "100%", borderRadius: 10 }} />}</div>}
      </div>}
      {p.estado !== "recibida" && p.estado !== "rechazada" && <RegistrarInfraccion p={p} llamar={llamar} showToast={showToast} alGuardar={alGuardar} />}
      {p.tipo === "mudanza" && p.estado !== "recibida" && p.estado !== "rechazada" && <div style={card}>
        <div style={{ fontWeight: 700, marginBottom: 6 }}>Inspección de espacios comunes</div>
        {["pre", "post"].map(m => p.inspeccion && p.inspeccion[m] && <div key={m} style={{ fontSize: 14, padding: "3px 0" }}>{m === "pre" ? "Antes" : "Después"}: <b>{p.inspeccion[m].resultado === "danos" ? "daños detectados" : "sin novedades"}</b> · {fCl(p.inspeccion[m].fecha)}{p.inspeccion[m].nota ? " · " + p.inspeccion[m].nota : ""}</div>)}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0" }}>
          <select style={{ ...inp, width: "auto" }} value={ins.momento} onChange={e => setIns(x => ({ ...x, momento: e.target.value }))}><option value="pre">Antes de la mudanza</option><option value="post">Después de la mudanza</option></select>
          <select style={{ ...inp, width: "auto" }} value={ins.resultado} onChange={e => setIns(x => ({ ...x, resultado: e.target.value }))}><option value="sin_novedad">Sin novedades</option><option value="danos">Daños detectados</option></select>
        </div>
        <textarea style={{ ...inp, minHeight: 56 }} placeholder="Observaciones" value={ins.nota} onChange={e => setIns(x => ({ ...x, nota: e.target.value }))} />
        <div style={{ margin: "8px 0" }}><input type="file" accept="image/*" multiple onChange={async e => { const fs = []; for (const f of [...e.target.files].slice(0, 3)) { try { fs.push(await leerArchivo(f, ins.momento === "pre" ? "inspeccion_pre" : "inspeccion_post")); } catch (x) { showToast(x.message, "error"); } } setInsFotos(fs); }} /> {insFotos.length ? insFotos.length + " foto(s)" : ""}</div>
        <button style={btn(false)} disabled={ocup} onClick={() => guardar({ inspeccion: ins, archivos: insFotos.map(f => ({ ...f, clase: ins.momento === "pre" ? "inspeccion_pre" : "inspeccion_post" })) })}>Guardar inspección</button>
      </div>}
      <div style={card}>
        <label style={lbl}>Comentario para el residente {p.estado === "recibida" ? "(obligatorio si rechazas)" : ""}</label>
        <textarea style={{ ...inp, minHeight: 60 }} value={motivo} onChange={e => setMotivo(e.target.value)} />
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10, justifyContent: "flex-end" }}>
          {p.estado === "recibida" && !p.acuse && <button style={btn(false)} disabled={ocup} onClick={() => guardar({ acuse: true })}>📨 Acusar recibo</button>}
          {p.estado !== "rechazada" && p.estado !== "terminada" && <button style={btn(false, { color: C.err })} disabled={ocup} onClick={() => guardar({ estado: "rechazada", motivo })}>Rechazar</button>}
          {p.estado === "recibida" && <button style={btn(true, { background: C.ok })} disabled={ocup} onClick={async () => { if (c.identidad !== "verificada" || !c.alDia || (conf.requerida && conf.estado !== "confirmada")) { if (!await confirmar("Esta solicitud tiene advertencias (identidad, registro o confirmación del propietario). ¿Autorizar de todas formas?")) return; } guardar({ estado: "autorizada", motivo, avisarTorres: avisar }); }}>Autorizar</button>}
          {p.estado === "autorizada" && <button style={btn(true)} disabled={ocup} onClick={() => guardar({ estado: "terminada", motivo })}>Marcar terminada</button>}
          {p.estado !== "recibida" && <button style={btn(false)} disabled={ocup} onClick={() => guardar({ estado: "recibida", motivo })}>Volver a revisión</button>}
        </div>
        {p.acuse && <div style={{ fontSize: 13, color: C.ok, marginTop: 8 }}>✓ Recibo acusado el {fCl(p.acuse.fecha)}</div>}
        {(p.tipo === "obra" || p.tipo === "servicio") && p.estado === "recibida" && !p.avisoTorres && <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 14, marginTop: 8 }}><input type="checkbox" checked={avisar} onChange={e => setAvisar(e.target.checked)} /> {p.tipo === "servicio" ? "Al autorizar, avisar a la torre de la unidad qué personal ingresará y en qué horario" + (d.corte === "si" || (d.espacios || []).some(x => x === "fachada" || x === "techo") ? " (también a la torre vecina, por corte de servicio o trabajos en fachada o techo)" : "") : "Al autorizar, avisar por correo a la torre de la unidad y a su torre vecina"}</label>}
        {p.avisoTorres && <div style={{ fontSize: 13, color: C.ok, marginTop: 8 }}>✓ Aviso enviado a torres {(p.avisoTorres.torres || []).join(" y ")} ({p.avisoTorres.enviados} correos)</div>}
        <div style={{ fontSize: 12, color: C.sub, marginTop: 8 }}>Al cambiar el estado, el residente recibe un correo con el comentario.</div>
      </div>
      {!!(p.historial || []).length && <div style={{ fontSize: 12, color: C.sub }}>{p.historial.slice().reverse().map((h, i) => <div key={i}>{fCl(h.fecha)} · {h.accion}{h.nota ? " · " + h.nota : ""} · {h.por}</div>)}</div>}
    </div>
  </div>;
}
const Fragmento = ({ children }) => <>{children}</>;

// Firma dibujada con el dedo o el mouse; entrega la imagen PNG en base64 (sin el prefijo data:)
function Firma({ onChange, nombre }) {
  const ref = useRef(null), dib = useRef(false), hay = useRef(false);
  useEffect(() => { const c = ref.current, k = window.devicePixelRatio || 1; c.width = c.offsetWidth * k; c.height = c.offsetHeight * k;
    const x = c.getContext("2d"); x.scale(k, k); x.lineWidth = 2.2; x.lineCap = "round"; x.lineJoin = "round"; x.strokeStyle = "#101828"; }, []);
  const pos = e => { const r = ref.current.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const ini = e => { e.preventDefault(); ref.current.setPointerCapture(e.pointerId); dib.current = true; const [a, b] = pos(e); const x = ref.current.getContext("2d"); x.beginPath(); x.moveTo(a, b); };
  const mov = e => { if (!dib.current) return; const [a, b] = pos(e); const x = ref.current.getContext("2d"); x.lineTo(a, b); x.stroke(); hay.current = true; };
  const fin = () => { if (!dib.current) return; dib.current = false; if (hay.current) onChange(ref.current.toDataURL("image/png").split(",")[1]); };
  const borrar = () => { const c = ref.current; c.getContext("2d").clearRect(0, 0, c.width, c.height); hay.current = false; onChange(""); };
  return <div style={{ marginTop: 12 }}>
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}><span style={lbl}>Firma{nombre ? " de " + nombre : ""}</span><button type="button" onClick={borrar} style={btn(false, { minHeight: 32, fontSize: 12 })}>Borrar</button></div>
    <canvas ref={ref} aria-label="Recuadro para firmar" onPointerDown={ini} onPointerMove={mov} onPointerUp={fin} onPointerLeave={fin}
      style={{ width: "100%", height: 140, border: "1.5px dashed #98A2B3", borderRadius: 10, background: "#fff", touchAction: "none", cursor: "crosshair", display: "block" }} />
    <div style={{ fontSize: 12, color: C.sub, marginTop: 4 }}>Firma con el dedo o con el mouse dentro del recuadro.</div>
  </div>;
}
