import { useState, useEffect, useMemo } from "react";
import readXlsxFile from "read-excel-file";

// ══════════════ COBRANZA ══════════════
// La administración carga la lista de deudores (Excel) y elige el responsable.
// El responsable llama, escribe por WhatsApp o correo, y registra cada gestión con su seguimiento.

const API = "/api/cobranza";
const C = { pri: "#1E3A5F", sub: "#667085", line: "#EAECF0", ok: "#067647", okBg: "#ECFDF3", warn: "#B54708", warnBg: "#FFFAEB", err: "#B42318", errBg: "#FEF3F2", blue: "#175CD3", blueBg: "#EFF8FF" };
const card = { background: "#fff", border: "1px solid " + C.line, borderRadius: 14, padding: 16, marginBottom: 12 };
const btn = (pri, x = {}) => ({ minHeight: 40, padding: "0 14px", borderRadius: 10, border: pri ? "none" : "1px solid #D0D5DD", background: pri ? C.pri : "#fff", color: pri ? "#fff" : "#344054", fontWeight: 600, fontSize: 14, cursor: "pointer", ...x });
const inp = { width: "100%", boxSizing: "border-box", minHeight: 40, borderRadius: 10, border: "1px solid #D0D5DD", padding: "0 10px", fontSize: 14, fontFamily: "inherit" };
const chip = (c, bg) => ({ display: "inline-block", padding: "3px 10px", borderRadius: 999, fontSize: 12, fontWeight: 700, color: c, background: bg, whiteSpace: "nowrap" });
const pesos = n => "$" + Math.round(Number(n) || 0).toLocaleString("es-CL");
const fCl = s => { const m = String(s || "").match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[3] + "-" + m[2] + "-" + m[1] : ""; };
const fHora = s => { try { return new Date(s).toLocaleString("es-CL", { timeZone: "America/Santiago", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }); } catch (_) { return ""; } };
const hoyCl = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Santiago" });
const masDias = n => new Date(Date.parse(hoyCl() + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);

const EST = {
  contactar: ["Por contactar", C.blue, C.blueBg], contactado: ["Contactado", "#344054", "#F2F4F7"], compromiso: ["Compromiso de pago", C.ok, C.okBg],
  incumplido: ["Compromiso incumplido", C.err, C.errBg], repactar: ["Pide repactar", C.warn, C.warnBg], pagado: ["Pagó", C.ok, C.okBg], equivocado: ["Número equivocado", C.sub, "#F2F4F7"],
};
const RES = [["no_contesta", "📵 No contesta"], ["mensaje", "💬 Mensaje enviado"], ["compromiso", "🤝 Compromiso de pago"], ["repactar", "🔁 Pide repactar"], ["pagado", "✅ Pagó"], ["equivocado", "❌ Número equivocado"], ["otro", "📝 Otro"]];
const RES_TXT = Object.fromEntries(RES.concat([["salio", "📋 Salió de la lista"]]));

const telLimpio = t => { let d = String(t || "").replace(/\D/g, ""); if (d.length === 9 && d[0] === "9") d = "56" + d; if (d.length === 8) d = "569" + d; return d; };
const msgWsp = x => `Hola${x.nombre ? " " + x.nombre.split(" ")[0] : ""}, le escribimos de la administración de la Comunidad Edificio 12 Norte. Según nuestros registros, la unidad ${x.unidad} mantiene una deuda de gastos comunes de ${pesos(x.monto)}${x.meses ? " (" + x.meses + (x.meses === 1 ? " mes" : " meses") + ")" : ""}. ¿Podemos coordinar el pago o un convenio? Si ya pagó, por favor envíenos el comprobante. Muchas gracias.`;

// Reconoce las columnas del Excel por su encabezado
const CAMPOS = [["unidad", "Unidad / depto *", /unidad|depto|dpto|departamento|propiedad/i], ["torre", "Torre / dirección", /torre|direcc|edificio|block/i], ["nombre", "Nombre", /nombre|propietario|residente|titular/i],
  ["telefono", "Teléfono", /tel|fono|celular|móvil|movil|whats/i], ["correo", "Correo", /correo|mail/i], ["monto", "Monto adeudado *", /monto|deuda|saldo|total|adeud|\$/i], ["meses", "Meses de atraso", /mes|atraso|periodo/i]];

// Lee la primera hoja. Si el lector simple falla (Excel exportado de otros programas, .xls o .csv), usa uno más completo.
async function leerFilas(f) {
  if (/\.xlsx$/i.test(f.name)) { try { return await readXlsxFile(f); } catch (_) { /* se intenta con el otro lector */ } }
  const XLSX = await import("xlsx");
  const wb = XLSX.read(await f.arrayBuffer(), { type: "array", cellDates: true });
  const hoja = wb.Sheets[wb.SheetNames[0]];
  if (!hoja) throw new Error("El archivo no tiene hojas");
  return XLSX.utils.sheet_to_json(hoja, { header: 1, defval: "", raw: true });
}

// ── Datos desde el Registro de Copropietarios (misma clave de unidad que usa el servidor: "1060-C3") ──
function claveUnidadC(dir, depto) {
  const nums = String(dir || "").match(/\d{3,4}/g), t = nums ? nums[nums.length - 1] : "";
  let d = String(depto || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); const m = d.match(/^(\d)([A-Z])$/); if (m) d = m[2] + m[1];
  return t && d ? t + "-" + d : "";
}
function claveDeFilaC(unidad, torre) {
  const u = String(unidad || "").trim(), nums = u.match(/\d{3,4}/g), t = torre ? String(torre) : nums ? nums[0] : "";
  const resto = u.replace(t, "").replace(/\b(depto|dpto|departamento|torre|block|edificio|unidad)\b\.?/gi, " ").replace(/[N][°º]/gi, " ").replace(/[\s\-\/·,.]+/g, " ").trim();
  return claveUnidadC(t, resto || u) || u.toUpperCase();
}
const okMail = v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || "").trim());
// Por unidad: nombre, teléfono y correo (primero propietario, luego residente y contactos)
function mapaRegistro(lista) {
  const m = {};
  for (const r of lista || []) {
    const k = claveUnidadC(r.direccion, r.depto); if (!k) continue;
    const d = r.datos || {}, cs = Array.isArray(r.contactos) ? r.contactos : [], o = r.ocupante || {};
    const tel = [d.prop_tel, d.res_tel, o.telefono, ...cs.map(c => c && c.telefono)].map(x => String(x || "").trim()).find(x => x.replace(/\D/g, "").length >= 8) || "";
    const mail = [d.prop_mail, d.res_mail, o.correo, ...cs.map(c => c && c.correo)].map(x => String(x || "").trim()).find(okMail) || "";
    const nombre = [d.prop_nombre, d.res_nombre, o.nombre, ...cs.map(c => c && c.nombre)].map(x => String(x || "").trim()).find(Boolean) || "";
    m[k] = { nombre, telefono: tel, correo: mail.toLowerCase() };
  }
  return m;
}

function CargarLista({ llamar, showToast, alTerminar, cerrar, leerRegistro }) {
  const [filas, setFilas] = useState(null), [enc, setEnc] = useState([]), [map, setMap] = useState({}), [nombre, setNombre] = useState(""), [resp, setResp] = useState(""), [usuarios, setUsuarios] = useState([]), [env, setEnv] = useState(false);
  useEffect(() => { llamar({ accion: "usuarios" }).then(r => r.ok && setUsuarios(r.usuarios)); const d = new Date(); setNombre("Cobranza " + d.toLocaleDateString("es-CL", { month: "long", year: "numeric", timeZone: "America/Santiago" })); }, []);
  const leer = async f => {
    try {
      const rows = (await leerFilas(f)).map(r => (r || []).map(c => c == null ? "" : c instanceof Date ? c.toISOString().slice(0, 10) : String(c)));
      const iHead = rows.findIndex(r => r.filter(Boolean).length >= 2 && r.some(c => /unidad|depto|dpto|monto|deuda|saldo/i.test(c)));
      const h = iHead >= 0 ? rows[iHead] : rows[0];
      const m = {}; CAMPOS.forEach(([k, , re]) => { const i = h.findIndex((c, j) => re.test(c) && !Object.values(m).includes(j)); if (i >= 0) m[k] = i; });
      setEnc(h); setMap(m); setFilas(rows.slice((iHead >= 0 ? iHead : 0) + 1).filter(r => r.some(Boolean)));
    } catch (e) { showToast("No pude leer el Excel: " + e.message, "error"); }
  };
  const datos = useMemo(() => (filas || []).map(r => Object.fromEntries(CAMPOS.map(([k]) => [k, map[k] !== undefined && map[k] !== "" ? r[map[k]] : ""]))).filter(x => String(x.unidad).trim()), [filas, map]);
  const guardar = async () => {
    if (map.unidad === undefined || map.monto === undefined) return showToast("Indica qué columna es la unidad y cuál el monto.", "error");
    if (!resp) return showToast("Elige el responsable.", "error");
    setEnv(true);
    // Completa con el Registro de Copropietarios lo que falte en el Excel
    let filasEnv = datos, completados = 0;
    if (leerRegistro) try {
      const rg = await leerRegistro(); const mp = rg && rg.ok ? mapaRegistro(rg.data) : null;
      if (mp) filasEnv = datos.map(f => { const x = mp[claveDeFilaC(f.unidad, f.torre)]; if (!x) return f;
        const n = { ...f, nombre: String(f.nombre || "").trim() || x.nombre, telefono: String(f.telefono || "").trim() || x.telefono, correo: String(f.correo || "").trim() || x.correo };
        if (n.nombre !== f.nombre || n.telefono !== f.telefono || n.correo !== f.correo) completados++; return n; });
    } catch (_) { /* sin registro se carga igual */ }
    const r = await llamar({ accion: "cargar", nombre, responsable: resp, filas: filasEnv }); setEnv(false);
    if (r.ok && completados) showToast(completados + " unidades completadas con datos del Registro de Copropietarios", "success");
    if (!r.ok) return showToast(r.error || "No se pudo cargar", "error");
    showToast(`Lista cargada: ${r.carga.unidades} unidades (${r.carga.nuevos} nuevas, ${r.carga.siguen} siguen, ${r.carga.salieron} salieron)`, "success"); alTerminar(r.carga.id);
  };
  return <div style={card}>
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}><div style={{ fontWeight: 700, fontSize: 16, flex: 1 }}>📤 Cargar lista de cobranza</div><button style={btn(false)} onClick={cerrar}>Cerrar</button></div>
    <p style={{ fontSize: 13, color: C.sub, margin: "6px 0 12px" }}>Sube el Excel de deudores. Necesita al menos la unidad y el monto adeudado; el teléfono y el correo que falten se completan desde el Registro de Copropietarios.</p>
    <input type="file" accept=".xlsx,.xls,.csv" onChange={e => e.target.files[0] && leer(e.target.files[0])} />
    {filas && <>
      <div style={{ fontWeight: 600, margin: "14px 0 6px" }}>Columnas del Excel ({datos.length} unidades)</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 8 }}>
        {CAMPOS.map(([k, t]) => <label key={k} style={{ fontSize: 13 }}>{t}<select style={inp} value={map[k] === undefined ? "" : map[k]} onChange={e => setMap({ ...map, [k]: e.target.value === "" ? undefined : Number(e.target.value) })}>
          <option value="">— no está —</option>{enc.map((h, i) => <option key={i} value={i}>{h || "Columna " + (i + 1)}</option>)}</select></label>)}
      </div>
      <div style={{ overflowX: "auto", marginTop: 10 }}><table style={{ borderCollapse: "collapse", fontSize: 12, minWidth: 520 }}>
        <thead><tr>{CAMPOS.map(([k, t]) => <th key={k} style={{ textAlign: "left", padding: 4, borderBottom: "1px solid " + C.line, color: C.sub }}>{t.replace(" *", "")}</th>)}</tr></thead>
        <tbody>{datos.slice(0, 5).map((x, i) => <tr key={i}>{CAMPOS.map(([k]) => <td key={k} style={{ padding: 4, borderBottom: "1px solid " + C.line }}>{x[k]}</td>)}</tr>)}</tbody></table>
        {datos.length > 5 && <div style={{ fontSize: 12, color: C.sub }}>… y {datos.length - 5} más</div>}</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(220px,1fr))", gap: 8, marginTop: 12 }}>
        <label style={{ fontSize: 13 }}>Nombre de la lista<input style={inp} value={nombre} onChange={e => setNombre(e.target.value)} /></label>
        <label style={{ fontSize: 13 }}>Responsable de las llamadas *<select style={inp} value={resp} onChange={e => setResp(e.target.value)}><option value="">Elige…</option>{usuarios.map(u => <option key={u.email} value={u.email}>{(u.nombre ? u.nombre + " · " : "") + u.email + " (" + u.rol + ")"}</option>)}</select></label>
      </div>
      <button style={btn(true, { marginTop: 12 })} disabled={env} onClick={guardar}>{env ? "Cargando…" : "Guardar lista y asignar"}</button>
      <div style={{ fontSize: 12, color: C.sub, marginTop: 6 }}>Si había una lista anterior, las unidades que ya no aparecen quedan como "Pagó" y las que siguen conservan su historial de llamadas.</div>
    </>}
  </div>;
}

function Gestion({ x, llamar, showToast, alGuardar }) {
  const [res, setRes] = useState(""), [nota, setNota] = useState(""), [cf, setCf] = useState(masDias(7)), [cm, setCm] = useState(x.monto || ""), [prox, setProx] = useState(masDias(3)), [env, setEnv] = useState(false);
  const [edit, setEdit] = useState(false), [tel, setTel] = useState(x.telefono || ""), [mail, setMail] = useState(x.correo || "");
  const guardar = async () => {
    if (!res) return showToast("Elige el resultado.", "error");
    setEnv(true); const r = await llamar({ accion: "gestion", id: x.id, resultado: res, nota, compromisoFecha: cf, compromisoMonto: cm, proximo: prox }); setEnv(false);
    if (!r.ok) return showToast(r.error || "No se pudo guardar", "error"); showToast("Gestión registrada", "success"); setRes(""); setNota(""); alGuardar();
  };
  const t = telLimpio(x.telefono);
  return <div style={{ marginTop: 10, borderTop: "1px solid " + C.line, paddingTop: 10 }}>
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      {t ? <a href={"tel:+" + t} style={{ ...btn(true), display: "inline-flex", alignItems: "center", textDecoration: "none" }}>📞 Llamar</a> : <span style={{ fontSize: 13, color: C.err }}>Sin teléfono</span>}
      {t && <a href={"https://wa.me/" + t + "?text=" + encodeURIComponent(msgWsp(x))} target="_blank" rel="noreferrer" style={{ ...btn(false), display: "inline-flex", alignItems: "center", textDecoration: "none" }}>💬 WhatsApp</a>}
      {x.correo && <a href={"mailto:" + x.correo + "?subject=" + encodeURIComponent("Gastos comunes unidad " + x.unidad + " · Comunidad Edificio 12 Norte") + "&body=" + encodeURIComponent(msgWsp(x) + "\n\nAdministración\nComunidad Edificio 12 Norte")} style={{ ...btn(false), display: "inline-flex", alignItems: "center", textDecoration: "none" }}>✉️ Correo</a>}
      <button style={btn(false)} onClick={() => setEdit(!edit)}>✏️ Datos de contacto</button>
    </div>
    {edit && <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 8 }}>
      <input style={{ ...inp, flex: "1 1 160px" }} value={tel} onChange={e => setTel(e.target.value)} placeholder="Teléfono" />
      <input style={{ ...inp, flex: "1 1 200px" }} value={mail} onChange={e => setMail(e.target.value)} placeholder="Correo" />
      <button style={btn(true)} onClick={async () => { const r = await llamar({ accion: "editar", id: x.id, telefono: tel, correo: mail }); if (!r.ok) return showToast(r.error, "error"); setEdit(false); alGuardar(); }}>Guardar</button>
    </div>}
    <div style={{ fontWeight: 600, fontSize: 14, margin: "12px 0 6px" }}>Registrar resultado</div>
    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{RES.map(([k, l]) => <button key={k} aria-pressed={res === k} onClick={() => setRes(k)} style={btn(res === k, { minHeight: 36, fontSize: 13 })}>{l}</button>)}</div>
    {res && <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
      {res === "compromiso" && <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 8 }}>
        <label style={{ fontSize: 13 }}>Pagará el día<input type="date" style={inp} value={cf} onChange={e => setCf(e.target.value)} /></label>
        <label style={{ fontSize: 13 }}>Monto comprometido<input inputMode="numeric" style={inp} value={cm} onChange={e => setCm(e.target.value)} /></label></div>}
      {!["compromiso", "pagado", "equivocado"].includes(res) && <label style={{ fontSize: 13 }}>Próximo seguimiento<input type="date" style={inp} value={prox} onChange={e => setProx(e.target.value)} /></label>}
      <textarea rows={2} style={{ ...inp, padding: 8 }} value={nota} onChange={e => setNota(e.target.value)} placeholder="Nota (qué se conversó)" />
      <button style={btn(true)} disabled={env} onClick={guardar}>{env ? "Guardando…" : "Guardar gestión"}</button>
    </div>}
    {(x.gestiones || []).length > 0 && <div style={{ marginTop: 12 }}>
      <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 4 }}>Historial</div>
      {[...x.gestiones].reverse().map((g, i) => <div key={i} style={{ fontSize: 12, color: "#344054", padding: "4px 0", borderBottom: "1px solid " + C.line }}>
        <b>{fHora(g.fecha)}</b> · {RES_TXT[g.resultado] || g.resultado}{g.compromisoFecha ? " · pagará " + pesos(g.compromisoMonto) + " el " + fCl(g.compromisoFecha) : ""}{g.nota ? " — " + g.nota : ""} <span style={{ color: C.sub }}>({String(g.por || "").split("@")[0]})</span></div>)}
    </div>}
  </div>;
}

export function CobranzaAdmin({ showToast, getIdToken, leerRegistro }) {
  const [buscando, setBuscando] = useState(false);
  const [d, setD] = useState(null), [carga, setCarga] = useState(""), [fil, setFil] = useState("hoy"), [q, setQ] = useState(""), [abierto, setAbierto] = useState(""), [subir, setSubir] = useState(false);
  const llamar = async b => { try { const r = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...b, idToken: await getIdToken() }) }); return await r.json(); } catch (e) { return { ok: false, error: e.message }; } };
  const cargar = async (cid = carga) => { const r = await llamar({ accion: "listar", cargaId: cid }); setD(r.ok ? r : { error: r.error, items: [], cargas: [] }); if (r.ok) setCarga(r.cargaId); };
  useEffect(() => { cargar(""); }, []);
  if (!d) return <div style={card}>Cargando…</div>;
  if (d.error) return <div style={{ ...card, background: C.errBg, color: C.err }}>{d.error}</div>;
  const hoy = d.hoy, items = d.items;
  const activos = items.filter(x => !["pagado", "equivocado"].includes(x.estado));
  const cuenta = k => items.filter(x => x.estado === k).length;
  const paraHoy = activos.filter(x => x.proximo && x.proximo <= hoy);
  const FIL = { hoy: ["📅 Para hoy", paraHoy], pendientes: ["Por contactar", items.filter(x => x.estado === "contactar")], compromiso: ["Compromisos", items.filter(x => x.estado === "compromiso")], incumplido: ["Incumplidos", items.filter(x => x.estado === "incumplido")], repactar: ["Repactar", items.filter(x => x.estado === "repactar")], pagado: ["Pagaron", items.filter(x => x.estado === "pagado")], todas: ["Todas", items] };
  const vis = FIL[fil][1].filter(x => !q || (x.unidad + " " + x.nombre).toLowerCase().includes(q.toLowerCase())).sort((a, b) => (a.estado === "incumplido" ? -1 : 0) - (b.estado === "incumplido" ? -1 : 0) || (b.monto || 0) - (a.monto || 0));
  const cargaAct = d.cargas.find(c => c.id === carga);
  const porResp = {}; items.forEach(x => { const r = porResp[x.responsable] = porResp[x.responsable] || { n: 0, gestionadas: 0, pagaron: 0 }; r.n++; if ((x.gestiones || []).some(g => g.fecha > (cargaAct ? cargaAct.fecha : ""))) r.gestionadas++; if (x.estado === "pagado") r.pagaron++; });
  // Busca en el Registro el nombre, teléfono y correo que falten en la lista actual
  const completarRegistro = async () => {
    setBuscando(true);
    try {
      const rg = await leerRegistro(); if (!rg || !rg.ok) throw new Error((rg && rg.error) || "No se pudo leer el Registro");
      const mp = mapaRegistro(rg.data); let n = 0, sin = 0;
      for (const x of items) {
        const reg = mp[x.clave] || mp[claveDeFilaC(x.unidad)]; if (!reg) { sin++; continue; }
        const c = {}; if (!x.telefono && reg.telefono) c.telefono = reg.telefono; if (!x.correo && reg.correo) c.correo = reg.correo; if (!x.nombre && reg.nombre) c.nombre = reg.nombre;
        if (!Object.keys(c).length) continue;
        const r = await llamar({ accion: "editar", id: x.id, ...c }); if (r.ok) n++;
      }
      showToast(n ? n + " unidades completadas desde el Registro" + (sin ? " · " + sin + " no están en el Registro" : "") : "No había datos nuevos en el Registro" + (sin ? " (" + sin + " unidades no están en el Registro)" : ""), n ? "success" : "info");
      if (n) cargar();
    } catch (e) { showToast("No se pudo buscar en el Registro: " + e.message, "error"); }
    setBuscando(false);
  };
  const exportar = () => {
    const cab = ["Unidad", "Nombre", "Teléfono", "Correo", "Monto", "Meses", "Estado", "Compromiso fecha", "Compromiso monto", "Próximo seguimiento", "Responsable", "Última gestión", "Gestiones"];
    const filas = items.map(x => { const u = (x.gestiones || [])[x.gestiones.length - 1] || {}; return [x.unidad, x.nombre, x.telefono, x.correo, x.monto, x.meses, (EST[x.estado] || [x.estado])[0], x.compromiso ? fCl(x.compromiso.fecha) : "", x.compromiso ? x.compromiso.monto : "", fCl(x.proximo), x.responsable, u.fecha ? fHora(u.fecha) + " " + (RES_TXT[u.resultado] || "") + (u.nota ? " — " + u.nota : "") : "", (x.gestiones || []).length]; });
    const csv = "\ufeff" + [cab].concat(filas).map(r => r.map(c => '"' + String(c == null ? "" : c).replace(/"/g, '""') + '"').join(";")).join("\r\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })); a.download = (cargaAct ? cargaAct.nombre : "Cobranza") + ".csv"; a.click();
  };
  return <div>
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 12 }}>
      {d.cargas.length > 0 && <select style={{ ...inp, width: "auto", flex: "1 1 220px" }} value={carga} onChange={e => cargar(e.target.value)}>{d.cargas.map(c => <option key={c.id} value={c.id}>{c.nombre} · {c.unidades} unidades</option>)}</select>}
      {d.admin && <button style={btn(true)} onClick={() => setSubir(true)}>📤 Cargar lista (Excel)</button>}
      {d.admin && items.length > 0 && leerRegistro && <button style={btn(false)} disabled={buscando} onClick={completarRegistro}>{buscando ? "⏳ Buscando…" : "🔎 Completar desde el Registro"}</button>}
      {d.admin && items.length > 0 && <button style={btn(false)} onClick={exportar}>⬇️ Exportar a Excel</button>}
      <button style={btn(false)} onClick={() => cargar()}>↻</button>
    </div>
    {subir && <CargarLista llamar={llamar} showToast={showToast} leerRegistro={leerRegistro} cerrar={() => setSubir(false)} alTerminar={cid => { setSubir(false); cargar(cid); }} />}
    {!items.length ? <div style={{ ...card, textAlign: "center", color: C.sub }}>{d.admin ? "Todavía no hay listas de cobranza. Usa 📤 Cargar lista para subir el Excel de deudores y elegir el responsable." : "No tienes unidades de cobranza asignadas."}</div> : <>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(140px,1fr))", gap: 8, marginBottom: 12 }}>
        {[["Deuda pendiente", pesos(activos.reduce((s, x) => s + (x.monto || 0), 0)), C.pri], ["Para hoy", paraHoy.length, C.blue], ["Por contactar", cuenta("contactar"), C.blue], ["Con compromiso", cuenta("compromiso"), C.ok], ["Incumplidos", cuenta("incumplido"), C.err], ["Pagaron", cuenta("pagado"), C.ok]].map(([t, v, c]) =>
          <div key={t} style={{ ...card, marginBottom: 0, padding: 12 }}><div style={{ fontSize: 12, color: C.sub }}>{t}</div><div style={{ fontSize: 20, fontWeight: 800, color: c }}>{v}</div></div>)}
      </div>
      {d.admin && Object.keys(porResp).length > 0 && <div style={{ ...card, fontSize: 13 }}><b>Avance por responsable</b>{Object.entries(porResp).map(([r, v]) => <div key={r} style={{ marginTop: 4 }}>{r}: {v.gestionadas} de {v.n} gestionadas · {v.pagaron} pagaron</div>)}</div>}
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        {Object.entries(FIL).map(([k, [t, l]]) => <button key={k} aria-pressed={fil === k} onClick={() => setFil(k)} style={btn(fil === k, { minHeight: 34, borderRadius: 999, fontSize: 13 })}>{t} ({l.length})</button>)}
      </div>
      <input style={{ ...inp, marginBottom: 10 }} value={q} onChange={e => setQ(e.target.value)} placeholder="Buscar unidad o nombre" />
      {!vis.length ? <div style={{ ...card, color: C.sub, textAlign: "center" }}>Nada en esta vista.</div> : vis.map(x => <div key={x.id} style={{ ...card, borderLeft: "4px solid " + (EST[x.estado] || EST.contactar)[1] }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", cursor: "pointer" }} onClick={() => setAbierto(abierto === x.id ? "" : x.id)}>
          <div style={{ flex: "1 1 220px", minWidth: 0 }}><b>{x.unidad}</b> · {x.nombre || "(sin nombre)"}
            <div style={{ fontSize: 12, color: C.sub }}>{pesos(x.monto)}{x.meses ? " · " + x.meses + (x.meses === 1 ? " mes" : " meses") : ""}{x.origen === "sigue" ? " · sigue de la lista anterior" : ""}{x.compromiso && x.estado !== "pagado" ? " · compromiso " + pesos(x.compromiso.monto) + " el " + fCl(x.compromiso.fecha) : ""}{x.proximo && !["pagado", "equivocado"].includes(x.estado) ? " · seguimiento " + fCl(x.proximo) : ""}{d.admin ? " · " + String(x.responsable).split("@")[0] : ""}</div></div>
          <span style={chip(...(EST[x.estado] || EST.contactar).slice(1))}>{(EST[x.estado] || [x.estado])[0]}</span>
        </div>
        {abierto === x.id && <Gestion x={x} llamar={llamar} showToast={showToast} alGuardar={() => cargar()} />}
      </div>)}
    </>}
  </div>;
}

// Recordatorio para el Inicio: cuántas llamadas tocan hoy al usuario
export function CobranzaHoy({ getIdToken, setView }) {
  const [r, setR] = useState(null);
  useEffect(() => { (async () => { try { const t = await getIdToken(); if (!t) return; const j = await (await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion: "pendientes_hoy", idToken: t }) })).json(); if (j.ok) setR(j); } catch (_) {} })(); }, []);
  if (!r || (!r.hoy && !r.incumplidos)) return null;
  return <button onClick={() => setView("cobranza")} style={{ width: "100%", textAlign: "left", background: "#fff", border: "1px solid #e2e8f0", borderLeft: "4px solid #B54708", borderRadius: 10, padding: "12px 14px", cursor: "pointer", marginBottom: 12, display: "flex", gap: 12, alignItems: "center" }}>
    <span style={{ fontSize: 22 }}>💰</span><span style={{ flex: 1 }}><b>Cobranza: {r.hoy} llamada{r.hoy === 1 ? "" : "s"} para hoy</b>{r.incumplidos ? <span style={{ color: C.err }}> · {r.incumplidos} compromiso{r.incumplidos === 1 ? "" : "s"} incumplido{r.incumplidos === 1 ? "" : "s"}</span> : null}</span><span style={{ color: "#94a3b8" }}>›</span></button>;
}
