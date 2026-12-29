import { useState, useEffect, useRef, Fragment } from "react";
import { confirmar } from "./confirmar.js";
// En celular: botones y campos de al menos 40 px de alto (más fáciles de tocar)
if(typeof document!=="undefined"&&!document.getElementById("ca-tactil")){ const s=document.createElement("style"); s.id="ca-tactil";
  s.textContent="@media (max-width:640px){button,select,input:not([type=checkbox]):not([type=radio]):not([type=range]){min-height:40px}}"; document.head.appendChild(s); }
import { initializeApp, getApps, deleteApp } from "firebase/app";
import { getFirestore, collection, doc, getDoc, getDocs, setDoc, deleteDoc, deleteField, query, orderBy, where } from "firebase/firestore";
import { getAuth, signInWithEmailAndPassword, sendPasswordResetEmail, createUserWithEmailAndPassword, signOut } from "firebase/auth";
import { ParkingAdmin, estacsDeUnidad } from "./Parking.jsx";
import { PermisosAdmin } from "./Permisos.jsx";
import { CobranzaAdmin, CobranzaHoy } from "./Cobranza.jsx";
import QRCode from "qrcode";
import readXlsxFile from "read-excel-file";
import { getStorage, ref as storageRef, uploadBytes, getDownloadURL } from "firebase/storage";

// ── Firebase config ─────────────────────────────────────────────────────────
// Reemplaza estos valores con los de tu proyecto Firebase
// Firebase Console → Project Settings → Your apps → Config
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const fbApp = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
const fbDb  = getFirestore(fbApp);
const fbAuth = getAuth(fbApp);
const fbStorage = getStorage(fbApp);

// ── DB helpers (mantienen la misma interfaz que antes) ──────────────────────
// Los documentos siguen la estructura {id, data:{...}} igual que en Supabase
const dbGet = async (table, _filter="") => {
  const snap = await getDocs(collection(fbDb, table));
  return snap.docs.map(d => d.data());
};
const dbUpsert = async (table, item) => {
  const id = String(item.id || item.key || "");
  if (!id) return;
  await setDoc(doc(fbDb, table, id), item, { merge: true });
};
const dbDelete = async (table, idVal) => {
  // idVal puede ser "id=eq.XXX" (compat Supabase) o directo
  const id = String(idVal).replace(/^id=eq\./, "");
  await deleteDoc(doc(fbDb, table, id));
};
const dbPost = dbUpsert; // alias — en Firebase upsert y post son lo mismo
const dbPatch = async (table, filter, data) => {
  const id = String(filter).replace(/^id=eq\./, "");
  await setDoc(doc(fbDb, table, id), data, { merge: true });
};
const dbGetOne = async (table, id) => {
  const snap = await getDoc(doc(fbDb, table, String(id)));
  return snap.exists() ? snap.data() : null;
};

const signIn = async (email, pass) => {
  const cred = await signInWithEmailAndPassword(fbAuth, email, pass);
  return { access_token: await cred.user.getIdToken(), user: cred.user };
};

// Crea la cuenta de acceso (correo + contraseña) sin salir de la app.
// Se usa una conexión aparte para que el administrador no pierda su propia sesión.
// Devuelve "creada" o "existia" (si ese correo ya tenía cuenta).
const crearCuenta = async (email, pass) => {
  const app2 = initializeApp(firebaseConfig, "alta-" + Date.now());
  try {
    const a2 = getAuth(app2);
    await createUserWithEmailAndPassword(a2, email, pass);
    try { await signOut(a2); } catch (_) {}
    return "creada";
  } catch (ex) {
    if (ex && ex.code === "auth/email-already-in-use") return "existia";
    throw ex;
  } finally {
    try { await deleteApp(app2); } catch (_) {}
  }
};
const claveAzar = () => { const a = new Uint32Array(4); crypto.getRandomValues(a); return Array.from(a, n => n.toString(36)).join("") + "aA1"; };
const errCuenta = ex => ({
  "auth/invalid-email": "El correo no es válido.",
  "auth/weak-password": "La contraseña es muy corta (mínimo 6 caracteres).",
  "auth/operation-not-allowed": "El ingreso con correo y contraseña está desactivado en Firebase (Authentication → Sign-in method).",
  "auth/admin-restricted-operation": "Firebase tiene bloqueada la creación de cuentas desde la app (Authentication → Settings → User actions → permitir creación de cuentas).",
  "auth/network-request-failed": "Sin conexión. Revisa internet e intenta de nuevo.",
  "auth/too-many-requests": "Demasiados intentos. Espera unos minutos.",
}[ex && ex.code] || ("No se pudo crear la cuenta: " + ((ex && ex.message) || ex)));

// Achica una foto en el celular antes de subirla (máx. 1600 px, JPEG): de 3-8 MB pasa a ~200-400 KB
const fotoLiviana = (file, max=1600, q=0.8) => new Promise(resolve=>{
  if(!file||!/^image\/(jpe?g|png|webp|heic|heif)/i.test(file.type||"")||file.size<350*1024) return resolve(file);
  const url=URL.createObjectURL(file), img=new Image();
  img.onerror=()=>{ URL.revokeObjectURL(url); resolve(file); };
  img.onload=()=>{
    const k=Math.min(1,max/Math.max(img.naturalWidth,img.naturalHeight));
    const c=document.createElement("canvas"); c.width=Math.round(img.naturalWidth*k); c.height=Math.round(img.naturalHeight*k);
    c.getContext("2d").drawImage(img,0,0,c.width,c.height); URL.revokeObjectURL(url);
    c.toBlob(b=>resolve(b&&b.size<file.size?b:file),"image/jpeg",q);
  };
  img.src=url;
});
const uploadImg = async (file, path) => {
  const liv = await fotoLiviana(file);
  const r = storageRef(fbStorage, "imagenes/" + (liv!==file ? path.replace(/\.(png|heic|heif|webp)$/i,".jpg") : path));
  await uploadBytes(r, liv, { contentType: liv.type || file.type || "image/jpeg" });
  return getDownloadURL(r);
};

const SITE_URL = "https://condoadmin-rouge.vercel.app";
// Solo el personal con sesión puede enviar correos desde la app (api/send-email exige su token).
// Los avisos a residentes sin sesión los envía el servidor.
const sendMail = async (to, subject, body) => {
  if (!to || !to.includes("@")) return;
  try {
    const t = fbAuth.currentUser ? await fbAuth.currentUser.getIdToken() : null;
    if (!t) return;
    await fetch(SITE_URL + "/api/send-email", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + t },
      body: JSON.stringify({ to, subject, body }),
    });
  } catch (ex) {
    console.warn("sendMail error", ex);
  }
};

const ROLES = ["Administrador","Administrador Edificio","Conserjeria","Residente","Comite","Proveedor"];
const STATUSES = ["Ingresada","En revision","Asignada","En proceso","Resuelta","Cerrada","Rechazada"];
const PRIORITIES = ["Emergencia","Alta","Media","Baja"];
const SC = {Ingresada:"#6366f1","En revision":"#f59e0b",Asignada:"#3b82f6","En proceso":"#8b5cf6",Resuelta:"#10b981",Cerrada:"#6b7280",Rechazada:"#ef4444"};
const PC = {Emergencia:"#ef4444",Alta:"#f97316",Media:"#f59e0b",Baja:"#6b7280"};
const PB = {Emergencia:"#fef2f2",Alta:"#fff7ed",Media:"#fffbeb",Baja:"#f9fafb"};
const MANT_SC = {Vigente:"#10b981","Por vencer":"#f59e0b",Vencida:"#ef4444","En ejecucion":"#6366f1",Completada:"#6b7280"};
const MANT_SB = {Vigente:"#f0fdf4","Por vencer":"#fffbeb",Vencida:"#fef2f2","En ejecucion":"#eef2ff",Completada:"#f9fafb"};
const MANT_CATS = ["Equipos/Maquinaria","Infraestructura","Sistemas"];
const MANT_SUBCATS = {"Equipos/Maquinaria":["Ascensor","Motor porton","Bomba agua","Bomba calor","Generador","Otro"],"Infraestructura":["Techumbres","Fachadas","Piscina","Quincho","Sala eventos","Otro"],"Sistemas":["Electrico","Gas","Agua potable","Citofonia","Camaras","Otro"]};
const MANT_TIPOS = ["Preventiva","Correctiva","Certificacion","Revision tecnica"];
const MANT_ESTADOS = ["Vigente","Por vencer","Vencida","En ejecucion","Completada"];
const INV_CATS = ["Herramientas","Electrico","Plomeria","Pintura","Limpieza","Jardines","Perimetral","Motor","Otros"];
const INV_UNITS = ["unidad","caja","kg","litro","metro","rollo","par","juego"];
const MAT_STATUS = ["Por adquirir","Adquirido","Entregado"];
const MAT_COLOR = {"Por adquirir":"#f59e0b",Adquirido:"#6366f1",Entregado:"#10b981"};
const ITEM_STATES = ["Bueno","Regular","Malo","No aplica"];
const ITEM_COLOR = {Bueno:"#10b981",Regular:"#f59e0b",Malo:"#ef4444","No aplica":"#667085","":"#d1d5db"};
const URGENCY_LEVELS = ["Baja","Media","Alta","Critica"];
const ESTADOS_INFORME = ["Resuelto","Resuelto parcialmente","Requiere revisión"];
const ADMIN_CATS = {
  "Gestión":["Circular informativa","Acta de reunión","Carta a residente","Aviso general","Otro"],
  "Finanzas":["Pago de gastos comunes","Deuda morosa","Cotización","Factura proveedor","Fondo de reserva","Otro"],
  "Documentos":["Solicitud de certificado","Reglamento interno","Contrato proveedor","Permiso municipal","Otro"],
  "Comité":["Convocatoria reunión","Acuerdo de comité","Votación","Otro"],
  "Legal":["Reclamo residente","Infracción reglamento","Denuncia","Mediación","Otro"],
  "Proveedores":["Solicitud de cotización","Evaluación proveedor","Término de contrato","Otro"]
};
const DEF_CATS = {
  Electricidad:["Corte de luz","Falla de circuito","Luminaria","Tablero electrico","Otro"],
  Gas:["Olor a gas","Corte suministro","Fuga","Otro"],
  Agua:["Corte de agua","Presion baja","Fuga","Medidor","Otro"],
  Filtraciones:["Techo","Muro","Piso","Ventana","Otro"],
  Ascensores:["Parada emergencia","Ruido anormal","Puerta defectuosa","Otro"],
  Citofonia:["Citofono sin senal","Puerta danada","Control acceso","Otro"],
  "Espacios comunes":["Sala eventos","Quincho","Piscina","Gimnasio","Estacionamiento","Otro"],
  Perimetral:["Reja perimetral","Porton peatonal","Porton vehicular","Muro","Cerco electrico","Otro"],
  Motor:["Motor porton vehicular","Motor porton peatonal","Automatismo danado","Barrera vehicular","Otro"],
  Seguridad:["Incidente","Camara danada","Acceso no autorizado","Alarma","Otro"],
  Aseo:["Pasillo sucio","Retiro basura","Area comun","Otro"],
  Jardines:["Poda","Riego","Dano en plantas","Sistema riego","Otro"],
  Otros:["Ruidos molestos","Mascotas","Dano propiedad comun","Otro"]
};
const CL_SECTIONS = [
  {id:"s1",label:"Cierres perimetrales",items:["Reja perimetral","Porton peatonal","Porton vehicular","Cerraduras","Bisagras","Automatizacion","Citofonia","Senaletica"]},
  {id:"s2",label:"Jardines",items:["Cesped","Arboles","Arbustos","Macizos","Sistema riego","Podas","Maleza","Estado general"]},
  {id:"s3",label:"Iluminacion",items:["Luminarias ext","Luminarias pasillos","Luces acceso","Luces estacionamiento","Alumbrado perimetral","Cableado visible","Interruptores"]},
  {id:"s4",label:"Mobiliario",items:["Bancas","Basureros","Juegos infantiles","Bicicleteros","Senaletica interior","Barandas","Rejas interiores"]},
  {id:"s5",label:"Canerias",items:["Canerias visibles","Filtraciones","Goteras","Llaves de paso","Sumideros","Canaletas","Bajadas de agua","Acumulacion agua"]},
  {id:"s6",label:"Techumbres",items:["Techo principal","Cubiertas","Tejas","Sellos","Senales humedad","Riesgo desprendimiento"]},
  {id:"s7",label:"Muros",items:["Muros perimetrales","Fachadas","Grietas","Humedad","Pintura deteriorada","Revestimientos","Vandalismo"]},
  {id:"s8",label:"Circulaciones",items:["Veredas","Pavimentos","Escaleras","Rampas","Pasamanos","Estacionamientos","Senalizacion","Obstaculos"]},
  {id:"s9",label:"Aseo",items:["Limpieza areas comunes","Basura","Escombros","Graffitis","Olores"]}
];
const EQUIP_TIPOS = [
  {id:"e1",nombre:"Extintores",icono:"🧯",frecuencia:"Anual"},
  {id:"e2",nombre:"Red húmeda/seca",icono:"🚒",frecuencia:"Anual"},
  {id:"e3",nombre:"Tableros eléctricos",icono:"⚡",frecuencia:"Anual"},
  {id:"e4",nombre:"Ascensores",icono:"🛗",frecuencia:"Semestral"},
  {id:"e5",nombre:"Calderas/Calefactores",icono:"🔥",frecuencia:"Anual"},
  {id:"e6",nombre:"Estanques de agua",icono:"💧",frecuencia:"Semestral"},
  {id:"e7",nombre:"Cámaras CCTV",icono:"🎥",frecuencia:"Anual"},
  {id:"e8",nombre:"Puertas cortafuego",icono:"🚪",frecuencia:"Anual"},
  {id:"e9",nombre:"Piscina",icono:"🏊",frecuencia:"Mensual"},
  {id:"e10",nombre:"Ventilación",icono:"🌬️",frecuencia:"Semestral"},
  {id:"e11",nombre:"Generador",icono:"⚙️",frecuencia:"Anual"},
  {id:"e12",nombre:"Bomba de agua",icono:"🔧",frecuencia:"Anual"},
  {id:"e13",nombre:"Motor portón",icono:"🚗",frecuencia:"Anual"},
  {id:"e14",nombre:"Citófonos",icono:"📞",frecuencia:"Anual"},
  {id:"e15",nombre:"Alarmas",icono:"🔔",frecuencia:"Anual"},
  // Elementos del plan de emergencia (Ley 21.442 art. 40; extintores certificados según D.S. 36)
  {id:"e16",nombre:"Luces de emergencia",icono:"💡",frecuencia:"Semestral"},
  {id:"e17",nombre:"Detectores de humo",icono:"🚨",frecuencia:"Anual"},
  {id:"e18",nombre:"Botiquín de primeros auxilios",icono:"🩹",frecuencia:"Semestral"},
  {id:"e19",nombre:"Señalética de evacuación",icono:"🪧",frecuencia:"Anual"},
  {id:"e20",nombre:"Gabinetes red húmeda",icono:"🧵",frecuencia:"Anual"}
];
const PERMS = {
  Administrador:["create","viewAll","assign","changeStatus","closeCases","createTask","viewReports","viewEmails","manageConfig","comment","inspection","inventory","viewAs","manageWork","mantencion","mantRead"],
  "Administrador Edificio":["create","viewAll","assign","changeStatus","closeCases","createTask","viewReports","viewEmails","comment","inspection","inventory","manageWork","mantencion","mantRead"],
  Conserjeria:["create","viewOps","changeStatusLimited","comment","inspection","inventory","manageWork","mantencion","mantRead"],
  Residente:["create","viewOwn"],
  Comite:["viewAll","viewReports","inspectionRead","inventoryRead","mantRead"],
  Proveedor:["viewAssigned","recordProgress","uploadEvidence","resolveTask","comment","providerDash"]
};
const can = (role,action) => (PERMS[role]||[]).includes(action);
const fmt = d => { try { return new Date(d).toLocaleString("es-CL",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"}); } catch(_){ return ""; }};
// Las fechas sin hora ("2026-11-05") se interpretan como día local; si no, en Chile se mostraban un día antes
const parseF = d => { const m=typeof d==="string"&&/^(\d{4})-(\d{2})-(\d{2})$/.exec(d); return m?new Date(+m[1],+m[2]-1,+m[3]):new Date(d); };
const fmtD = d => { try { return parseF(d).toLocaleDateString("es-CL"); } catch(_){ return ""; }};
const uid = () => Math.random().toString(36).slice(2,9);
const genCode = (arr,pfx) => {
  const nums = (arr||[]).map(r => { const n = parseInt((r.id||r.code||"").replace(pfx,"").replace(/\D/g,""),10); return isNaN(n)?0:n; });
  return pfx+String((nums.length?Math.max(0,...nums):0)+1).padStart(3,"0");
};
const getMantStatus = m => {
  if(!m) return "Vigente";
  if(m.status==="En ejecucion"||m.status==="Completada") return m.status;
  if(!m.nextDate) return "Vigente";
  const d = (new Date(m.nextDate)-new Date())/86400000;
  return d<0?"Vencida":d<=30?"Por vencer":"Vigente";
};
const mkItems = ov => {
  const o=ov||{}, items={};
  CL_SECTIONS.forEach(s => s.items.forEach(n => {
    const k=s.id+"_"+n;
    items[k]={state:"",obs:"",urgency:"",images:[],reqId:null,...(o[k]||{})};
  }));
  return items;
};
const normReq = r => ({comments:[],history:[],attachmentsInitial:[],assignedTo:"Sin asignar",dueDate:null,isUrgent:false,...(r||{})});
const normTask = t => ({comments:[],attachments:[],materials:[],status:"Ingresada",informe:"",tiempoUsado:"",...(t||{})});
const normMant = m => ({history:[],comments:[],documents:[],...(m||{})});
const normInsp = i => { const b=i||{}; return {...b,items:mkItems(b.items)}; };
// ── Helpers de análisis (compartidos por Dashboard y Reportes) ──────────────
const esAbierta = r => !["Cerrada","Rechazada"].includes(r.status);
const fechaCierre = r => { const h=[...(r.history||[])].reverse().find(x=>x.to==="Cerrada"); return h&&h.date?h.date:null; };
const diasCierre = r => { const f=fechaCierre(r); if(!f||!r.createdAt) return null; const d=(new Date(f)-new Date(r.createdAt))/86400000; return isNaN(d)||d<0?null:d; };
// Promedio solo sobre las solicitudes que tienen fecha de cierre registrada
const promDias = list => { const ds=list.map(diasCierre).filter(d=>d!==null); return ds.length?Math.round(ds.reduce((a,b)=>a+b,0)/ds.length*10)/10:null; };
const fmtDias = d => d===null?"---":(d<10?String(d).replace(".",","):String(Math.round(d)))+(d===1?" día":" días");
const diasAbierta = r => { const d=Math.floor((Date.now()-new Date(r.createdAt))/86400000); return isNaN(d)||d<0?0:d; };
const mesKey = d => { const x=new Date(d); return isNaN(x)?"":x.getFullYear()+"-"+String(x.getMonth()+1).padStart(2,"0"); };
const ultMeses = n => { const b=new Date(), out=[]; for(let i=n-1;i>=0;i--){ const d=new Date(b.getFullYear(),b.getMonth()-i,1); out.push({key:mesKey(d),label:d.toLocaleString("es-CL",{month:"short",year:"2-digit"})}); } return out; };
const tareaPend = t => !!t.dueDate&&!(t.informe||"").trim()&&t.status!=="Completada"&&t.status!=="Cancelada";
const diffDue = t => { const h=new Date(); h.setHours(0,0,0,0); return Math.ceil((parseF(t.dueDate)-h)/86400000); };
const ordPrioridad = (a,b) => (PRIORITIES.indexOf(a.priority)-PRIORITIES.indexOf(b.priority))||(new Date(a.createdAt)-new Date(b.createdAt));
// ── Plazos (SLA), asignación, cierre y evaluación ───────────────────────────
const SLA_H = {Emergencia:4,Alta:24,Media:72,Baja:168};   // horas para resolver según prioridad
const slaTxt = p => { const h=SLA_H[p]; return h==null?"—":h<48?h+" h":(h/24)+" días"; };
const venceSLA = r => { const h=SLA_H[r.priority], c=new Date(r.createdAt); return h==null||isNaN(c)?null:new Date(c.getTime()+h*3600000); };
// Cerradas: true/false según si se cerró dentro del plazo (null si no hay fecha de cierre)
const enPlazo = r => { const v=venceSLA(r), f=fechaCierre(r); return r.status!=="Cerrada"||!v||!f?null:new Date(f)<=v; };
// Abiertas que ya pasaron su plazo
const fueraPlazo = r => { const v=venceSLA(r); return esAbierta(r)&&!!v&&Date.now()>v.getTime(); };
const fechaAsig = r => { const h=(r.history||[]).find(x=>x.to==="Asignada"||/^Asignada a /.test(x.action||"")); return h&&h.date?h.date:null; };
const horasAsignar = r => { const f=fechaAsig(r); if(!f||!r.createdAt) return null; const h=(new Date(f)-new Date(r.createdAt))/3600000; return isNaN(h)||h<0?null:h; };
const promNum = a => { const x=a.filter(v=>v!==null&&v!==undefined); return x.length?x.reduce((s,v)=>s+v,0)/x.length:null; };
const num1 = n => String(Math.round(n*10)/10).replace(".",",");
const fmtHoras = h => h===null?"---":h<1?Math.max(1,Math.round(h*60))+" min":h<48?num1(h)+" h":num1(h/24)+" días";
const atrasoTxt = r => { const v=venceSLA(r); return v?fmtHoras((Date.now()-v.getTime())/3600000):""; };
const pct = (a,b) => b?Math.round(a/b*100):null;
// Regla única de cierre: siempre con nota; la foto es opcional. Se usa desde Inicio y desde el detalle.
const cerrarReq = (r,nota,usuario) => { const now=new Date().toISOString(); return {...r,status:"Cerrada",closedAt:now,closeNote:nota,evalToken:uid()+uid()+uid(),history:[...(r.history||[]),{date:now,user:usuario,action:"Solicitud cerrada",from:r.status,to:"Cerrada",note:nota}]}; };
const reabrirReq = (r,usuario,motivo) => { const now=new Date().toISOString(); return {...r,status:"En proceso",closedAt:null,history:[...(r.history||[]),{date:now,user:usuario,action:"Solicitud reabierta",from:r.status,to:"En proceso",note:motivo||""}]}; };
// Correo de cierre al residente, con los enlaces para que confirme si quedó resuelto
const mailCierre = (r,nota) => {
  const base=SITE_URL+"/api/evaluar?id="+encodeURIComponent(r.id)+"&t="+encodeURIComponent(r.evalToken||"");
  return {requestId:r.id,date:new Date().toISOString(),to:r.requesterEmail,subject:"[CondoAdmin] Solicitud "+r.code+" cerrada",type:"Cierre",status:"Enviado",
    body:"Hola "+(r.requesterName||"")+",\n\nTu solicitud "+r.code+(r.category?" ("+r.category+")":"")+" fue cerrada.\n\nComentario de cierre: "+nota+"\n\n¿Quedó resuelto el problema? Cuéntanos con un clic:\n\n  Sí, quedó resuelto:  "+base+"&r=si\n\n  No quedó resuelto:  "+base+"&r=no\n\nTu respuesta nos ayuda a mejorar.\n\n— CondoAdmin"};
};
// La respuesta del residente vale solo para el cierre actual (si se reabre y se vuelve a cerrar, se pregunta de nuevo)
const evalDe = r => { const e=r&&r.evaluacion; return e&&typeof e.resuelto==="boolean"&&(!e.token||e.token===r.evalToken)?e:null; };
// Ley 21.442 art. 18: toda solicitud debe responderse dentro de 20 días corridos.
// Se considera respondida cuando deja "Ingresada / En revisión" (asignada, en proceso, cerrada o rechazada).
const PLAZO_LEGAL_DIAS = 20;
const SIN_RESPUESTA = ["Ingresada","En revision"];
const venceLegal = r => { const c=new Date(r.createdAt); return isNaN(c)?null:new Date(c.getTime()+PLAZO_LEGAL_DIAS*86400000); };
const fechaRespuesta = r => { if(SIN_RESPUESTA.includes(r.status)) return null; const h=(r.history||[]).find(x=>x.to&&!SIN_RESPUESTA.includes(x.to)); return h&&h.date?h.date:(r.closedAt||null); };
const porResponder = r => SIN_RESPUESTA.includes(r.status);
const diasLegal = r => { const v=venceLegal(r); return v?Math.ceil((v.getTime()-Date.now())/86400000):null; };
// true/false: si se respondió dentro de 20 días (null si no hay fecha de respuesta registrada)
const respondidaEnPlazo = r => { const f=fechaRespuesta(r), v=venceLegal(r); return !f||!v?null:new Date(f)<=v; };
const legalTxt = r => { const d=diasLegal(r); return d===null?"":d<0?"Plazo legal vencido hace "+Math.abs(d)+" día"+(Math.abs(d)===1?"":"s"):d===0?"Responder HOY (plazo legal)":"Responder en "+d+" día"+(d===1?"":"s"); };
const legalColor = r => { const d=diasLegal(r); return d===null?"#667085":d<0?"#D92D20":d<=5?"#d97706":"#475467"; };
const tieneCorreo = r => !!r.requesterEmail&&r.requesterEmail.includes("@");
// Documentos antiguos guardados como {id, data:{...}}: se aplanan al leer (lo que hay en data es lo más reciente)
const aplanar = d => { if(!d||!d.data||typeof d.data!=="object"||Array.isArray(d.data)) return d; const {data,...rest}=d; return {...rest,...data}; };
// Acceso del residente verificado con código por correo (se recuerda 30 días en el dispositivo)
const ACC_LS="ca_acceso";
const getAcceso = () => { try{ const a=JSON.parse(localStorage.getItem(ACC_LS)||"null"); return a&&a.email&&a.sesion&&a.hasta>Date.now()?a:null; }catch(_){ return null; } };
// Residente que entró por "Soy Residente" sin iniciar sesión
const esInvitado = s => !!s&&s.id==="guest";
// Residentes (con o sin cuenta) no leen la base directamente: el servidor les entrega solo sus datos (Ley 21.719)
const usaServidor = s => !!s&&(s.id==="guest"||s.rol==="Residente");
// Roles que pueden ver y gestionar todas las solicitudes (deben coincidir con las reglas de Firestore)
const ROLES_STAFF=["Administrador","Administrador Edificio","Conserjeria","Comite","Proveedor"];
// Copia mínima de cada usuario en roles/{correo}: las reglas de Firestore la usan para saber quién puede leer qué
const syncRol = async u => {
  const e=String((u&&u.email)||"").trim().toLowerCase();
  if(!e.includes("@")) return;
  await setDoc(doc(fbDb,"roles",e),{rol:u.rol||"",active:u.active!==false,nombre:u.nombre||""});
};
const quitarRol = async email => { const e=String(email||"").trim().toLowerCase(); if(e.includes("@")) await deleteDoc(doc(fbDb,"roles",e)); };
// Las llamadas al servidor (api/) devuelven JSON {ok, error}
const apiPost = async (ruta, body) => {
  const res=await fetch(SITE_URL+ruta,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  let j={}; try{ j=await res.json(); }catch(_){}
  return {...j,ok:res.ok&&!!j.ok,status:res.status};
};
// Reduce una foto (máx. 1280 px, JPEG) para que suba rápido y quepa en la base
const achicarFoto = (file, max=1280, q=0.6) => new Promise(resolve=>{
  const rd=new FileReader();
  rd.onerror=()=>resolve(null);
  rd.onload=()=>{
    const img=new Image();
    img.onerror=()=>resolve(rd.result);
    img.onload=()=>{
      const k=Math.min(1,max/Math.max(img.width,img.height));
      const c=document.createElement("canvas"); c.width=Math.round(img.width*k); c.height=Math.round(img.height*k);
      c.getContext("2d").drawImage(img,0,0,c.width,c.height);
      try{ resolve(c.toDataURL("image/jpeg",q)); }catch(_){ resolve(rd.result); }
    };
    img.src=rd.result;
  };
  rd.readAsDataURL(file);
});
const setAcceso = a => { try{ a?localStorage.setItem(ACC_LS,JSON.stringify(a)):localStorage.removeItem(ACC_LS); }catch(_){} };

// ── Styles ─────────────────────────────────────────────────────────────────
// Estilo CondoAdmin 2026: Inter, fondo #F4F5F7, tarjetas blancas, acento azul marino #1E3A5F
const bdg = (c,bg) => ({display:"inline-flex",alignItems:"center",padding:"3px 9px",borderRadius:99,fontSize:11,fontWeight:600,color:c,background:bg,whiteSpace:"nowrap"});
const mkBtn = (v,sm) => {
  const base={display:"inline-flex",alignItems:"center",justifyContent:"center",gap:6,padding:sm?"6px 11px":"10px 16px",minHeight:sm?32:40,borderRadius:sm?8:10,fontSize:sm?12:14,fontWeight:600,cursor:"pointer",border:"1px solid transparent",lineHeight:1.2,fontFamily:"inherit"};
  const vs={primary:{background:"#1E3A5F",color:"#fff"},secondary:{background:"#fff",color:"#101828",border:"1px solid #D0D5DD"},danger:{background:"#D92D20",color:"#fff"},success:{background:"#067647",color:"#fff"},ghost:{background:"transparent",color:"#6b7280"},warning:{background:"#f59e0b",color:"#fff"},purple:{background:"#8b5cf6",color:"#fff"}};
  return {...base,...(vs[v||"primary"])};
};
const BP=(sm)=>mkBtn("primary",sm), BS=(sm)=>mkBtn("secondary",sm), BD=(sm)=>mkBtn("danger",sm),
      BG=(sm)=>mkBtn("ghost",sm), BSu=(sm)=>mkBtn("success",sm), BW=(sm)=>mkBtn("warning",sm), BPu=(sm)=>mkBtn("purple",sm);
const card={background:"#fff",borderRadius:14,border:"1px solid #E4E7EC",padding:"16px",marginBottom:14};
const inp={width:"100%",padding:"10px 12px",minHeight:40,borderRadius:10,border:"1px solid #D0D5DD",fontSize:14,color:"#101828",background:"#fff",boxSizing:"border-box",fontFamily:"inherit"};
const sel={width:"100%",padding:"9px 12px",minHeight:40,borderRadius:10,border:"1px solid #D0D5DD",fontSize:14,color:"#101828",background:"#fff",boxSizing:"border-box",fontFamily:"inherit"};
const lbl={fontSize:12,fontWeight:600,color:"#344054",marginBottom:5,display:"block"};
const fg={marginBottom:10};
const thS={textAlign:"left",padding:"10px 12px",borderBottom:"1px solid #E4E7EC",background:"#F8F9FB",fontWeight:600,fontSize:11,color:"#475467",textTransform:"uppercase",letterSpacing:".04em",whiteSpace:"nowrap"};
const tdS={padding:"10px 12px",borderBottom:"1px solid #EEF0F3",verticalAlign:"middle",fontSize:13};
const tbl={width:"100%",borderCollapse:"collapse",fontSize:12};
const kpi={background:"#fff",borderRadius:14,border:"1px solid #E4E7EC",padding:"16px 18px"};
const alrt = t => ({padding:"10px 14px",borderRadius:10,fontSize:13,lineHeight:1.45,marginBottom:12,
  background:t==="error"?"#fef2f2":t==="success"?"#f0fdf4":t==="warning"?"#fffbeb":"#eff6ff",
  color:t==="error"?"#D92D20":t==="success"?"#16a34a":t==="warning"?"#92400e":"#1d4ed8",
  border:"1px solid "+(t==="error"?"#fca5a5":t==="success"?"#86efac":t==="warning"?"#fde68a":"#bfdbfe")});
const MSt={position:"fixed",inset:0,background:"rgba(16,24,40,.45)",zIndex:1000,display:"flex",alignItems:"flex-start",justifyContent:"center",padding:"8px",overflowY:"auto"};
const thumb={width:64,height:48,objectFit:"cover",borderRadius:8,border:"1px solid #E4E7EC"};

// ── Helpers ────────────────────────────────────────────────────────────────
// Íconos de línea simples para los menús (se ven igual en todos los teléfonos, a diferencia de los emojis)
const ICOS={
  edificio:<><rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M9 7h1M14 7h1M9 11h1M14 11h1M9 15h1M14 15h1M10.5 21v-3h3v3"/></>,
  casa:<><path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-5h4v5"/></>,
  llave:<><circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l2 2M15 8l2 2"/></>,
  alerta:<><path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17.2v.3"/></>,
  auto:<><path d="M4 16v-3.5L6.2 7h11.6L20 12.5V16z"/><path d="M4 12.5h16"/><circle cx="7.5" cy="17" r="1.8"/><circle cx="16.5" cy="17" r="1.8"/></>,
  documento:<><path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4M9 12h7M9 16h5"/></>,
  personas:<><circle cx="9" cy="8" r="3.2"/><path d="M3.5 20c.6-3.4 2.8-5 5.5-5s4.9 1.6 5.5 5"/><circle cx="17" cy="9" r="2.4"/><path d="M16 14.2c2.4.1 4 1.6 4.5 4.3"/></>,
  sos:<><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.2v.3"/></>,
};
const IcoMenu=({n,t=24})=><svg width={t} height={t} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICOS[n]}</svg>;
function OpcionMenu({ico,color,titulo,desc,onClick,destacada,externo,i=0}){
  return(<button type="button" className="ca-op" onClick={onClick} style={{animationDelay:(i*60)+"ms",width:"100%",background:destacada?color:"#fff",border:destacada?"none":"1px solid #E4E7EC",borderLeft:destacada?"none":"5px solid "+color,borderRadius:16,padding:"16px 16px 16px 14px",cursor:"pointer",display:"flex",alignItems:"center",gap:14,textAlign:"left",fontFamily:"inherit",boxShadow:destacada?"0 10px 24px "+color+"45":"0 2px 6px rgba(16,24,40,.06)"}}>
    <span style={{flexShrink:0,width:54,height:54,borderRadius:14,display:"flex",alignItems:"center",justifyContent:"center",background:destacada?"rgba(255,255,255,.2)":color,color:"#fff",boxShadow:destacada?"none":"0 4px 10px "+color+"40"}}><IcoMenu n={ico} t={26}/></span>
    <span style={{flex:1,minWidth:0}}><span style={{display:"block",fontWeight:700,fontSize:17,color:destacada?"#fff":"#101828"}}>{titulo}</span><span style={{display:"block",fontSize:13,lineHeight:1.4,marginTop:2,color:destacada?"rgba(255,255,255,.92)":"#475467"}}>{desc}</span></span>
    <span style={{flexShrink:0,fontSize:18,color:destacada?"#fff":color}} aria-hidden="true">{externo?"↗":"→"}</span>
  </button>);
}
// Animaciones del menú (aparecen suavemente y se hunden al tocar)
if(typeof document!=="undefined"&&!document.getElementById("ca-menu-css")){ const s=document.createElement("style"); s.id="ca-menu-css";
  s.textContent="@keyframes caSube{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}.ca-op{animation:caSube .35s ease both;transition:transform .12s ease,box-shadow .12s ease}.ca-op:active{transform:scale(.98)}@media (hover:hover){.ca-op:hover{transform:translateY(-1px)}}@media (prefers-reduced-motion:reduce){.ca-op{animation:none;transition:none}}"; document.head.appendChild(s); }
// Dibujo del edificio (tres torres) para el encabezado
const DibujoEdificio=({h=96})=>(<svg height={h} viewBox="0 0 160 96" aria-hidden="true" style={{display:"block"}}>
  <rect x="8" y="30" width="40" height="66" rx="3" fill="rgba(255,255,255,.16)"/><rect x="60" y="10" width="42" height="86" rx="3" fill="rgba(255,255,255,.26)"/><rect x="114" y="38" width="38" height="58" rx="3" fill="rgba(255,255,255,.16)"/>
  {[0,1,2,3,4,5].map(f=>[0,1,2].map(c=><rect key={"m"+f+c} x={66+c*11} y={18+f*12} width="7" height="6" rx="1" fill={(f+c)%3===0?"#FDE68A":"rgba(255,255,255,.55)"}/>))}
  {[0,1,2,3,4].map(f=>[0,1].map(c=><rect key={"a"+f+c} x={16+c*14} y={38+f*11} width="8" height="5" rx="1" fill={(f*2+c)%4===1?"#FDE68A":"rgba(255,255,255,.45)"}/>))}
  {[0,1,2,3].map(f=>[0,1].map(c=><rect key={"b"+f+c} x={121+c*14} y={46+f*11} width="8" height="5" rx="1" fill={(f+c)%3===2?"#FDE68A":"rgba(255,255,255,.45)"}/>))}
  <rect x="0" y="94" width="160" height="2" fill="rgba(255,255,255,.35)"/></svg>);
const saludoHora=()=>{ const h=Number(new Date().toLocaleString("en-US",{timeZone:"America/Santiago",hour:"numeric",hour12:false}))%24; return h<6?"Buenas noches":h<13?"Buenos días":h<20?"Buenas tardes":"Buenas noches"; };
const fechaHoyLarga=()=>{ const s=new Date().toLocaleDateString("es-CL",{timeZone:"America/Santiago",weekday:"long",day:"numeric",month:"long"}); return s.charAt(0).toUpperCase()+s.slice(1); };
// Avisos para residentes: los publica la administración + automáticos (trabajos de hoy, recordatorio del Registro)
function AvisosResidente(){
  const [av,setAv]=useState([]);
  useEffect(()=>{ let vivo=true; fetch("/api/permisos",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({accion:"avisos_publicos"})}).then(r=>r.json()).then(j=>{ if(vivo&&j&&j.ok) setAv(j.avisos||[]); }).catch(()=>{ /* sin avisos si no hay conexión */ }); return ()=>{vivo=false;}; },[]);
  if(!av.length) return null;
  return(<div style={{display:"flex",flexDirection:"column",gap:8,marginBottom:14}}>{av.map((a,k)=>{ const al=a.nivel==="alerta"; return(
    <div key={a.id||k} role={al?"alert":"status"} className="ca-op" style={{animationDelay:(k*60)+"ms",display:"flex",gap:10,alignItems:"flex-start",padding:"12px 14px",borderRadius:14,background:al?"#FFFAEB":"#EFF8FF",border:"1px solid "+(al?"#FEDF89":"#B2DDFF"),color:al?"#93370D":"#194185",fontSize:14,lineHeight:1.45}}>
      <span aria-hidden="true" style={{fontSize:18,lineHeight:1.2}}>{al?"⚠️":"📢"}</span>
      <span style={{flex:1}}>{a.texto}{a.accion==="registro"&&<> <a href="https://com12norte.github.io/administracion-edificio/copropietario.html" target="_blank" rel="noreferrer" style={{color:"inherit",fontWeight:700}}>Actualizar ahora ↗</a></>}</span>
    </div>);})}</div>);
}
// Administración: publicar y quitar avisos que ven los residentes en su menú
function AvisosResidentesAdmin({showToast}){
  const [lista,setLista]=useState(null), [f,setF]=useState({texto:"",nivel:"info",desde:"",hasta:""}), [env,setEnv]=useState(false), [abierto,setAbierto]=useState(false);
  const llamar=async b=>{ const t=fbAuth.currentUser?await fbAuth.currentUser.getIdToken():""; const r=await fetch("/api/permisos",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...b,idToken:t})}); return r.json(); };
  const cargar=async()=>{ try{ const j=await llamar({accion:"avisos_listar"}); setLista(j.ok?j.avisos:[]); }catch(_){ setLista([]); } };
  useEffect(()=>{ cargar(); },[]);
  const publicar=async()=>{ if(!f.texto.trim()){ showToast("Escribe el aviso","error"); return; } setEnv(true);
    try{ const j=await llamar({accion:"avisos_guardar",...f}); if(!j.ok) throw new Error(j.error); showToast("Aviso publicado para los residentes","success"); setF({texto:"",nivel:"info",desde:"",hasta:""}); setAbierto(false); cargar(); }catch(e){ showToast("No se pudo publicar: "+e.message,"error"); }
    setEnv(false); };
  const quitar=async a=>{ if(!await confirmar("¿Quitar el aviso «"+a.texto.slice(0,60)+"»? Los residentes dejarán de verlo.")) return;
    try{ const j=await llamar({accion:"avisos_quitar",id:a.id}); if(!j.ok) throw new Error(j.error); showToast("Aviso quitado","success"); cargar(); }catch(e){ showToast("No se pudo quitar: "+e.message,"error"); } };
  const vig=a=>{ const h=hoyISO(); return (!a.desde||a.desde<=h)&&(!a.hasta||a.hasta>=h); };
  return(<div style={{...card,padding:16,marginBottom:14}}>
    <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
      <div style={{flex:1,minWidth:200}}><div style={{fontWeight:700,fontSize:15,color:"#101828"}}>📢 Avisos para residentes</div><div style={{fontSize:13,color:"#475467"}}>Aparecen arriba del menú "Soy residente". Los trabajos autorizados de hoy se avisan solos (solo la torre, sin datos personales).</div></div>
      <button style={abierto?BS(true):BP(true)} onClick={()=>setAbierto(v=>!v)}>{abierto?"Cancelar":"＋ Nuevo aviso"}</button>
    </div>
    {abierto&&<div style={{marginTop:12,display:"grid",gap:10}}>
      <textarea style={{...inp,minHeight:70,padding:10}} maxLength={300} value={f.texto} onChange={e=>setF(p=>({...p,texto:e.target.value}))} placeholder="Ej: El jueves 26 habrá corte de agua en la torre 1060 de 9:00 a 13:00."/>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(150px,1fr))",gap:8}}>
        <div><label style={lbl}>Tipo</label><select style={sel} value={f.nivel} onChange={e=>setF(p=>({...p,nivel:e.target.value}))}><option value="info">📢 Informativo (azul)</option><option value="alerta">⚠️ Importante (amarillo)</option></select></div>
        <div><label style={lbl}>Mostrar desde</label><input type="date" style={inp} value={f.desde} onChange={e=>setF(p=>({...p,desde:e.target.value}))}/></div>
        <div><label style={lbl}>Mostrar hasta</label><input type="date" style={inp} value={f.hasta} onChange={e=>setF(p=>({...p,hasta:e.target.value}))}/></div>
      </div>
      <div style={{display:"flex",justifyContent:"flex-end"}}><button style={BP(true)} disabled={env} onClick={publicar}>{env?"Publicando…":"Publicar aviso"}</button></div>
    </div>}
    {lista&&lista.length>0&&<div style={{marginTop:12,display:"flex",flexDirection:"column",gap:6}}>{lista.map(a=><div key={a.id} style={{display:"flex",gap:8,alignItems:"center",padding:"8px 10px",borderRadius:10,background:a.nivel==="alerta"?"#FFFAEB":"#EFF8FF",fontSize:13}}>
      <span style={{flex:1}}>{a.nivel==="alerta"?"⚠️ ":"📢 "}{a.texto}<span style={{color:"#475467"}}> · {a.desde?"desde "+a.desde.split("-").reverse().join("-")+" ":""}{a.hasta?"hasta "+a.hasta.split("-").reverse().join("-"):"sin fecha de término"}{!vig(a)?" (no visible hoy)":""}</span></span>
      <button style={BG(true)} title="Quitar aviso" onClick={()=>quitar(a)}>✕</button></div>)}</div>}
  </div>);
}
const hoyISO=(d=new Date())=>d.toLocaleDateString("en-CA",{timeZone:"America/Santiago"}); // fecha AAAA-MM-DD en hora de Chile
function useMob(){
  const [m,setM]=useState(window.innerWidth<768);
  useEffect(()=>{const h=()=>setM(window.innerWidth<768);window.addEventListener("resize",h);return()=>window.removeEventListener("resize",h);},[]);
  return m;
}
function SBadge({s}){const c=SC[s]||"#475467";return <span style={bdg(c,c+"22")}>{s}</span>;}
function PBadge({p}){return <span style={{...bdg(PC[p]||"#475467",PB[p]||"#f9fafb"),fontWeight:700}}>{p==="Emergencia"?"⚠ ":""}{p}</span>;}
function MBadge({m}){const st=getMantStatus(m);const dot=st==="Vigente"?"✓":st==="Por vencer"?"!":st==="Vencida"?"✗":"~";return <span style={bdg(MANT_SC[st]||"#475467",MANT_SB[st]||"#f9fafb")}>{dot} {st}</span>;}
function IR({l,v}){return <div style={{display:"flex",justifyContent:"space-between",padding:"5px 0",borderBottom:"1px solid #F9FAFB",fontSize:12}}><span style={{color:"#475467"}}>{l}</span><span style={{fontWeight:600}}>{v==null?"---":String(v)}</span></div>;}
function Empty({msg,icono="🗂️",accion,onAccion}){return <div style={{textAlign:"center",padding:"36px 20px",color:"#475467",fontSize:14}}><div style={{fontSize:30,marginBottom:6,opacity:.8}}>{icono}</div><div>{msg}</div>{accion&&onAccion&&<button type="button" onClick={onAccion} style={{marginTop:12,minHeight:40,padding:"0 16px",borderRadius:10,border:"1px solid #D0D5DD",background:"#fff",color:"#344054",fontWeight:600,fontSize:14,cursor:"pointer"}}>{accion}</button>}</div>;}
function Kpi({value,label,color,mob,onClick}){return <div onClick={onClick} title={onClick?"Ver detalle":undefined} style={{...kpi,cursor:onClick?"pointer":"default",display:"flex",flexDirection:"column",gap:6}}><div style={{display:"flex",alignItems:"center",gap:7,fontSize:13,fontWeight:500,color:"#475467"}}><span style={{width:8,height:8,borderRadius:99,background:color,flexShrink:0}}/>{label}</div><div style={{fontSize:mob?22:30,fontWeight:700,letterSpacing:"-.02em",color:"#101828",lineHeight:1.1}}>{value}</div></div>;}
function Grid({cols,mob,children}){return <div style={{display:"grid",gridTemplateColumns:"repeat("+(mob?2:cols)+",minmax(0,1fr))",gap:mob?10:14,marginBottom:18}}>{children}</div>;}
function Tabs({tabs,active,onChange,accent}){
  const ac=accent||"#1E3A5F";
  return (
    <div style={{display:"flex",gap:4,borderBottom:"1px solid #E4E7EC",marginBottom:16,overflowX:"auto"}}>
      {tabs.map(t=>(
        <button key={t.id} onClick={()=>onChange(t.id)} style={{...BG(false),borderRadius:0,padding:"8px 12px",whiteSpace:"nowrap",borderBottom:active===t.id?"2px solid "+ac:"2px solid transparent",marginBottom:-2,color:active===t.id?ac:"#475467",fontWeight:active===t.id?700:400}}>
          {t.label}
        </button>
      ))}
    </div>
  );
}
function Loader(){return <div style={{display:"flex",alignItems:"center",justifyContent:"center",height:"100vh",flexDirection:"column",gap:16,background:"#F2F4F7"}}><div style={{width:40,height:40,border:"4px solid #E4E7EC",borderTop:"4px solid #3b82f6",borderRadius:"50%",animation:"spin 1s linear infinite"}}/><div style={{color:"#475467",fontSize:14}}>Cargando...</div><style>{"@keyframes spin{to{transform:rotate(360deg)}}"}</style></div>;}

// ── Sidebar ────────────────────────────────────────────────────────────────
const GRUPOS_NAV=["Operación","Edificio","Administración","Sistema"];
function Sidebar({navItems,view,session,viewAs,setViewAs,setView,setNavOpen,handleLogout,irAlMenu,er,mob}){
  const navTo = id => { setView(id); setNavOpen(false); };
  const isAct = id => view===id||(view==="detail"&&id==="requests");
  return (
    <div style={{width:mob?270:240,background:"#fff",borderRight:"1px solid #E4E7EC",display:"flex",flexDirection:"column",flexShrink:0,overflowY:"auto",position:mob?"fixed":"relative",top:0,left:0,bottom:0,height:mob?"100vh":"auto",zIndex:50}}>
      {!mob&&(
        <div onClick={()=>navTo(er==="Proveedor"?"provider":"dashboard")} style={{padding:"20px 16px 14px",display:"flex",alignItems:"center",gap:10,cursor:"pointer"}}>
          <div style={{width:34,height:34,borderRadius:9,background:"#1E3A5F",color:"#fff",display:"flex",alignItems:"center",justifyContent:"center",fontWeight:700,fontSize:15}}>C</div>
          <div><div style={{color:"#101828",fontWeight:700,fontSize:15}}>CondoAdmin</div>
          <div style={{color:"#475467",fontSize:12,marginTop:1}}>Edificio 12 Norte</div></div>
        </div>
      )}
      <nav style={{padding:"4px 10px",flex:1}}>
        {[...navItems].sort((x,y)=>GRUPOS_NAV.indexOf(x.grupo||"Operación")-GRUPOS_NAV.indexOf(y.grupo||"Operación")).map((n,i,arr)=>(
          <Fragment key={n.id}>
          {(i===0||(arr[i-1].grupo||"Operación")!==(n.grupo||"Operación"))&&(navItems.some(x=>x.grupo&&x.grupo!=="Operación"))&&
            <div style={{color:"#475467",fontSize:11,fontWeight:600,textTransform:"uppercase",letterSpacing:".06em",padding:i===0?"8px 10px 6px":"16px 10px 6px"}}>{n.grupo||"Operación"}</div>}
          <button onClick={()=>navTo(n.id)} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",padding:mob?"12px 10px":"9px 10px",marginBottom:2,cursor:"pointer",fontSize:14,fontFamily:"inherit",color:isAct(n.id)?"#1E3A5F":"#344054",background:isAct(n.id)?"#EEF2F7":"transparent",border:"none",borderRadius:8,fontWeight:isAct(n.id)?600:500,outline:"none"}}>
            <span style={{width:20,textAlign:"center",fontSize:15}}>{n.icon}</span>
            <span style={{flex:1}}>{n.label}</span>
            {n.badge>0&&<span title={n.badgeTitle} style={{background:n.badgeRed?"#FEE4E2":"#FDEAD7",color:n.badgeRed?"#B42318":"#93370D",borderRadius:99,fontSize:12,fontWeight:600,padding:"1px 8px"}}>{n.badge}</span>}
          </button>
          </Fragment>
        ))}
      </nav>
      <div style={{padding:"14px 16px",borderTop:"1px solid #EEF0F3"}}>
        <div style={{marginBottom:10}}>
          <div style={{color:"#101828",fontSize:13,fontWeight:600,marginBottom:2}}>{session.nombre}</div>
          <div style={{color:"#475467",fontSize:12,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",marginBottom:6}}>{session.email}</div>
          <span style={bdg("#1E3A5F","#EEF2F7")}>{session.rol}</span>
        </div>
        {can(session.rol,"viewAs")&&!viewAs&&(
          <div style={{marginBottom:8}}>
            <div style={{color:"#475467",fontSize:11,fontWeight:600,textTransform:"uppercase",letterSpacing:".06em",marginBottom:4}}>Ver como</div>
            <select style={{...sel,fontSize:13}} defaultValue="" onChange={ev=>{if(ev.target.value){setViewAs(ev.target.value);setView(ev.target.value==="Proveedor"?"provider":"dashboard");}}}>
              <option value="">Seleccionar perfil...</option>
              {ROLES.filter(r=>r!==session.rol).map(r=><option key={r}>{r}</option>)}
            </select>
          </div>
        )}
        {viewAs&&<button style={{...BS(true),width:"100%",justifyContent:"center",marginBottom:8}} onClick={()=>{setViewAs(null);setView("dashboard");}}>Salir de vista</button>}
        <button style={{...BS(true),width:"100%",justifyContent:"center"}} onClick={handleLogout}>Cerrar sesión</button>
      </div>
    </div>
  );
}

// ── Login ──────────────────────────────────────────────────────────────────
function LoginScreen({onLogin}){
  const [mode,setMode]=useState(()=>volverAlMenu?"menu_personal":null);
  const [email,setEmail]=useState(""); const [pass,setPass]=useState("");
  const [load,setLoad]=useState(false); const [err,setErr]=useState("");
  const [resEmail,setResEmail]=useState(""); const [resErr,setResErr]=useState("");
  const [loggedUser,setLoggedUser]=useState(()=>{ const u=volverAlMenu; volverAlMenu=null; return u; }); // usuario autenticado esperando elegir módulo

  const doLogin=async()=>{
    if(!email||!pass){setErr("Ingrese correo y contraseña");return;}
    if(load) return;
    setLoad(true);setErr("");
    try{
      const correo=email.trim();
      const auth=await signIn(correo,pass);
      // Se busca el usuario tal como se escribió y también en minúsculas
      let users=[];
      for(const e of [...new Set([correo.toLowerCase(),correo])]){
        try{
          const snap=await getDocs(query(collection(fbDb,"usuarios"),where("email","==",e),where("active","==",true)));
          users=snap.docs.map(d=>d.data());
        }catch(ex){ console.warn("Consulta de usuario rechazada para",e,ex&&ex.code); }
        if(users.length) break;
      }
      if(!users||users.length===0) throw new Error("Usuario no encontrado o inactivo");
      // Se entra directo a Inicio: Parking y Comprobantes están en el menú lateral
      onLogin({...users[0],token:auth.access_token});
    }catch(ex){
      const c=ex&&ex.code||"";
      if(c==="auth/invalid-credential"||c==="auth/wrong-password"||c==="auth/user-not-found"||c==="auth/invalid-email"){
        setErr("Correo o contraseña incorrectos. Si es tu primer ingreso o la olvidaste, toca «¿Olvidaste tu contraseña?» y te llegará un correo para crearla.");
      } else if(c==="auth/too-many-requests"||ex.message?.includes("rate limit")||ex.message?.includes("429")){
        setErr("Demasiados intentos. Espera unos minutos e intenta de nuevo.");
      } else if(c==="auth/network-request-failed"){
        setErr("Sin conexión. Revisa internet e intenta de nuevo.");
      } else if(c==="auth/user-disabled"){
        setErr("Esta cuenta está deshabilitada. Contacta a la administración.");
      } else {
        setErr(ex.message||"Credenciales incorrectas");
      }
    }
    setLoad(false);
  };

  const doResidente=()=>{
    if(!resEmail||!/\S+@\S+\.\S+/.test(resEmail)){setResErr("Ingrese un correo válido");return;}
    onLogin({id:"guest",nombre:"Residente",email:resEmail,rol:"Residente",token:null,openNewReq:true});
  };

  if(!mode) return(
    <div style={{display:"flex",alignItems:"center",justifyContent:"center",minHeight:"100vh",background:"#F2F4F7",fontFamily:"Inter,system-ui,sans-serif",padding:"24px 16px",boxSizing:"border-box"}}>
      <div style={{width:"100%",maxWidth:420}}>
        <div style={{textAlign:"center",marginBottom:18}}>
          <div style={{background:"linear-gradient(160deg,#1E3A5F,#2E5A8F)",borderRadius:24,padding:"22px 20px 0",margin:"0 auto 18px",color:"#fff",boxShadow:"0 14px 30px rgba(30,58,95,.28)",overflow:"hidden"}}>
            <div style={{fontWeight:800,fontSize:26,letterSpacing:-.3}}>CondoAdmin</div>
            <div style={{fontSize:15,marginTop:4,fontWeight:600,opacity:.95}}>Comunidad Edificio 12 Norte</div>
            <div style={{fontSize:13,marginTop:2,opacity:.8}}>Viña del Mar</div>
            <div style={{display:"flex",justifyContent:"center",marginTop:14}}><DibujoEdificio h={84}/></div>
          </div>
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:12}}>
          <OpcionMenu i={0} ico="casa" color="#175CD3" titulo="Soy residente" desc="Estacionamiento, incidencias, permisos y Registro de Copropietarios" onClick={()=>setMode("residente")} destacada/>
          <OpcionMenu i={1} ico="llave" color="#1E3A5F" titulo="Acceso personal" desc="Administración, Conserjería y Comité" onClick={()=>setMode("personal")}/>
        </div>
        <div style={{textAlign:"center",marginTop:24}}><a href="/privacidad.html" target="_blank" rel="noreferrer" style={{color:"#475467",fontSize:13,fontWeight:500}}>🔒 Política de privacidad</a></div>
      </div>
    </div>
  );

  if(mode==="residente") return(
    <div style={{minHeight:"100vh",background:"#F2F4F7",fontFamily:"Inter,system-ui,sans-serif",boxSizing:"border-box"}}>
      <div style={{background:"linear-gradient(160deg,#1E3A5F,#2E5A8F)",color:"#fff",borderRadius:"0 0 28px 28px",padding:"14px 16px 0",boxShadow:"0 10px 24px rgba(30,58,95,.25)",overflow:"hidden"}}>
        <div style={{maxWidth:480,margin:"0 auto"}}>
          <button onClick={()=>{setMode(null);setResErr("");setResEmail("");}} style={{background:"rgba(255,255,255,.14)",border:"1px solid rgba(255,255,255,.3)",color:"#fff",borderRadius:10,minHeight:40,padding:"0 14px",fontSize:14,fontWeight:600,cursor:"pointer",display:"inline-flex",alignItems:"center",gap:6}}>← Volver</button>
          <div style={{display:"flex",alignItems:"flex-end",gap:10,marginTop:14}}>
            <div style={{flex:1,paddingBottom:18}}>
              <div style={{fontSize:13,opacity:.85}}>{fechaHoyLarga()}</div>
              <div style={{fontWeight:800,fontSize:24,marginTop:2}}>{saludoHora()} 👋</div>
              <div style={{fontSize:14,opacity:.9,marginTop:2}}>Comunidad Edificio 12 Norte</div>
            </div>
            <DibujoEdificio h={92}/>
          </div>
        </div>
      </div>
      <div style={{width:"100%",maxWidth:480,margin:"0 auto",padding:"18px 16px 32px",boxSizing:"border-box"}}>
        <AvisosResidente/>
        <div style={{fontWeight:700,fontSize:15,color:"#344054",margin:"0 2px 10px"}}>¿Qué necesitas hacer hoy?</div>
        <div style={{display:"flex",flexDirection:"column",gap:10}}>
          <OpcionMenu i={0} ico="alerta" color="#D92D20" titulo="Reportar una incidencia" desc="Problemas en tu depto o en espacios comunes, y controles remotos" onClick={()=>onLogin({id:"guest",nombre:"Residente",email:"",rol:"Residente",token:null,openNewReq:true})}/>
          <OpcionMenu i={1} ico="auto" color="#067647" titulo="Estacionamiento" desc="Registra tus patentes y consulta tu estacionamiento" onClick={()=>{ window.location.href="/?parking"; }}/>
          <OpcionMenu i={2} ico="documento" color="#6941C6" titulo="Permisos y formularios" desc="Mudanzas, obras e instalación de servicios" onClick={()=>{ window.location.href="/?permisos"; }}/>
          <OpcionMenu i={3} ico="personas" color="#1E3A5F" titulo="Registro de Copropietarios" desc="Datos de tu unidad y contacto de emergencia" onClick={()=>window.open("https://com12norte.github.io/administracion-edificio/copropietario.html","_blank")} externo/>
          <OpcionMenu i={4} ico="sos" color="#C4320A" titulo="Plan de emergencia" desc="Qué hacer en un sismo o incendio, vías de evacuación y teléfonos" onClick={()=>window.open(SITE_URL+"/api/plan-emergencia","_blank")} externo/>
        </div>
        <div style={{textAlign:"center",marginTop:22,fontSize:13,color:"#475467"}}>Comunidad Edificio 12 Norte · <a href="/privacidad.html" target="_blank" rel="noreferrer" style={{color:"#475467"}}>Privacidad</a></div>
      </div>
    </div>
  );

  if(mode==="menu_personal"&&loggedUser) return(
    <div style={{display:"flex",alignItems:"center",justifyContent:"center",height:"100vh",background:"#101828",fontFamily:"Inter,system-ui,sans-serif",padding:16}}>
      <div style={{width:"100%",maxWidth:420}}>
        <div style={{textAlign:"center",marginBottom:32}}>
          <div style={{fontSize:40,marginBottom:8}}>👋</div>
          <div style={{fontWeight:700,fontSize:20,color:"#fff"}}>Hola, {loggedUser.nombre}</div>
          <div style={{color:"#667085",fontSize:13,marginTop:4}}>¿A qué módulo deseas acceder?</div>
        </div>
        <div style={{display:"flex",flexDirection:"column",gap:12}}>
          <button onClick={()=>onLogin(loggedUser)} style={{background:"linear-gradient(135deg,#6366f1,#4f46e5)",border:"none",borderRadius:14,padding:"18px 20px",cursor:"pointer",display:"flex",alignItems:"center",gap:14,boxShadow:"0 4px 14px rgba(99,102,241,.4)"}}>
            <div style={{fontSize:32}}>🚨</div>
            <div style={{textAlign:"left"}}><div style={{color:"#fff",fontWeight:700,fontSize:16}}>Incidencias</div><div style={{color:"#c7d2fe",fontSize:12,marginTop:2}}>Gestión de solicitudes y órdenes</div></div>
            <div style={{marginLeft:"auto",color:"#c7d2fe",fontSize:18}}>→</div>
          </button>
          <button onClick={()=>{ vistaInicial="parking"; onLogin(loggedUser); }} style={{background:"linear-gradient(135deg,#059669,#047857)",border:"none",borderRadius:14,padding:"18px 20px",cursor:"pointer",display:"flex",alignItems:"center",gap:14,boxShadow:"0 4px 14px rgba(5,150,105,.4)"}}>
            <div style={{fontSize:32}}>🅿️</div>
            <div style={{textAlign:"left"}}><div style={{color:"#fff",fontWeight:700,fontSize:16}}>Parking</div><div style={{color:"#a7f3d0",fontSize:12,marginTop:2}}>Gestión de estacionamientos</div></div>
            <div style={{marginLeft:"auto",color:"#a7f3d0",fontSize:18}}>→</div>
          </button>
          <button onClick={()=>{ vistaInicial="comprobantes"; onLogin(loggedUser); }} style={{background:"linear-gradient(135deg,#b45309,#92400e)",border:"none",borderRadius:14,padding:"18px 20px",cursor:"pointer",display:"flex",alignItems:"center",gap:14,boxShadow:"0 4px 14px rgba(180,83,9,.4)"}}>
            <div style={{fontSize:32}}>🧾</div>
            <div style={{textAlign:"left"}}><div style={{color:"#fff",fontWeight:700,fontSize:16}}>Comprobante y Controles</div><div style={{color:"#fde68a",fontSize:12,marginTop:2}}>Comprobantes de entrega y listado de controles</div></div>
            <div style={{marginLeft:"auto",color:"#fde68a",fontSize:18}}>→</div>
          </button>
        </div>
      </div>
    </div>
  );

  return(
    <div style={{display:"flex",alignItems:"center",justifyContent:"center",height:"100vh",background:"#101828",fontFamily:"Inter,system-ui,sans-serif",padding:16}}>
      <div style={{width:"100%",maxWidth:380}}>
        <button onClick={()=>{setMode(null);setErr("");}} style={{background:"rgba(255,255,255,.08)",border:"1px solid rgba(255,255,255,.15)",color:"#667085",borderRadius:8,padding:"6px 12px",fontSize:13,cursor:"pointer",marginBottom:24}}>← Volver</button>
        <div style={{textAlign:"center",marginBottom:32}}><div style={{fontSize:48,marginBottom:12}}>🔑</div><div style={{fontWeight:700,fontSize:22,color:"#fff"}}>Acceso Personal</div></div>
        {err&&<div style={{background:"#fef2f2",border:"1px solid #fca5a5",color:"#D92D20",padding:"8px 12px",borderRadius:8,fontSize:13,marginBottom:16}}>{err}</div>}
        <div style={{marginBottom:14}}><label style={{...lbl,color:"#667085"}}>Correo</label><input style={{...inp,background:"#101828",border:"1px solid #344054",color:"#fff"}} type="email" value={email} onChange={ev=>setEmail(ev.target.value)} onKeyDown={ev=>ev.key==="Enter"&&doLogin()}/></div>
        <div style={{marginBottom:8}}><label style={{...lbl,color:"#667085"}}>Contraseña</label><input style={{...inp,background:"#101828",border:"1px solid #344054",color:"#fff"}} type="password" value={pass} onChange={ev=>setPass(ev.target.value)} onKeyDown={ev=>ev.key==="Enter"&&doLogin()}/></div>
        <div style={{textAlign:"right",marginBottom:20}}>
          <button onClick={async()=>{
            if(!email||!email.includes("@")){setErr("Ingrese su correo primero");return;}
            try{await sendPasswordResetEmail(fbAuth,email);setErr("✓ Mail enviado a "+email);}catch(_){setErr("Error al enviar.");}
          }} style={{background:"none",border:"none",color:"#6366f1",fontSize:12,cursor:"pointer",textDecoration:"underline"}}>¿Olvidaste tu contraseña?</button>
        </div>
        <button style={{width:"100%",padding:"13px",background:"#3b82f6",color:"#fff",border:"none",borderRadius:10,fontSize:15,fontWeight:600,cursor:"pointer"}} onClick={doLogin} disabled={load}>{load?"Ingresando...":"Ingresar"}</button>
      </div>
    </div>
  );
}

// ── App ────────────────────────────────────────────────────────────────────
export default function App(){
  const mob=useMob();
  const [session,setSession]=useState(null);
  const [loading,setLoading]=useState(true);
  const [viewAs,setViewAs]=useState(null);
  // Si en el menú de módulos eligió Parking o Comprobantes, entra directo a esa sección (con su misma sesión)
  const [view,setView]=useState(()=>{ const v=vistaInicial; vistaInicial=null; return v||"dashboard"; });
  const [reqs,setReqs]=useState([]);
  const [tasks,setTasks]=useState([]);
  const [atts,setAtts]=useState([]);
  const [emails,setEmails]=useState([]);
  const [inspections,setInsp]=useState([]);
  const [inventory,setInv]=useState([]);
  const [mant,setMant]=useState([]);
  const [cats,setCats]=useState(Object.entries(DEF_CATS).map(([name,subs],i)=>({id:"cat"+i,name,subs,active:true,order:i})));
  // Torres del condominio. Se usan tal cual cuando no se puede leer la configuración (residente sin sesión)
  const [towers,setTowers]=useState([...["1036","1038","1052","1054","1060","1061","1080","1081"].map(n=>({id:"t"+n,name:n,label:"Torre "+n,active:true})),{id:"t4",name:"Comun",label:"Área común",active:true}]);
  const [equipos,setEquipos]=useState(EQUIP_TIPOS.map(eq=>({...eq,active:false})));
  const [certs,setCerts]=useState([]);
  const [usuarios,setUsuarios]=useState([]);
  const [selReq,setSelReq]=useState(null);
  const [showNew,setShowNew]=useState(false);
  const [toast,setToast]=useState(null);
  const [navOpen,setNavOpen]=useState(false);

  const er=session?(viewAs||session.rol):"Residente";
  // Permisos: lista para el aviso del Inicio y el número del menú (admin ve todo; conserjería solo lo autorizado hoy)
  const [permisosLista,setPermisosLista]=useState(null);
  const cargarPermisos=async()=>{ try{ const t=fbAuth.currentUser?await fbAuth.currentUser.getIdToken():""; if(!t) return; const j=await (await fetch("/api/permisos",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({accion:"listar",idToken:t})})).json(); if(j.ok) setPermisosLista(j.permisos||j.lista||j.data||[]); }catch(_){} };
  useEffect(()=>{ if(session&&["Administrador","Administrador Edificio","Conserjeria"].includes(session.rol)) cargarPermisos(); },[session,view]);
  const toastT=useRef(null);
  const showToast=(msg,type)=>{clearTimeout(toastT.current);setToast({msg,type:type||"success"});toastT.current=setTimeout(()=>setToast(null),type==="error"?6000:3200);};
  const [dataLoading,setDataLoading]=useState(false);
  const [listTab,setListTab]=useState("abiertas");
  const goList=t=>{setListTab(t);setView("requests");};

  const handleLogin=user=>{
    setSession(user);
    if(user.openNewReq) setShowNew(true);
    if(user.rol==="Residente") setView("mis_reqs");
    else if(vistaInicial){ setView(vistaInicial); }
    else setView("dashboard");
    vistaInicial=null;
  };
  const handleLogout=()=>{setAcceso(null);setSession(null);setViewAs(null);setView("dashboard");};
  // Volver al menú de módulos (Incidencias / Parking / Comprobantes) sin cerrar sesión
  const irAlMenu=()=>{ if(!session||usaServidor(session)) return; volverAlMenu=session; setViewAs(null); setView("dashboard"); setSession(null); };
  // Botón «atrás» del navegador o del celular: primero vuelve al inicio de la app y, desde ahí, al menú de módulos
  const viewRef=useRef(view); viewRef.current=view;
  useEffect(()=>{
    if(!session) return;
    try{ window.history.pushState({condo:true},""); }catch(_){}
    const alVolver=()=>{
      const inicio=usaServidor(session)?"mis_reqs":"dashboard";
      if(viewRef.current!==inicio) setView(inicio);
      try{ window.history.pushState({condo:true},""); }catch(_){}
    };
    window.addEventListener("popstate",alVolver);
    return()=>window.removeEventListener("popstate",alVolver);
  },[session]);

  useEffect(()=>{setLoading(false);},[]);

  useEffect(()=>{
    if(!session) return;
    (async()=>{
      setDataLoading(true);
      try{
        // El residente sin sesión no puede leer la base (reglas de Firebase): solo se intenta la configuración
        const invitado=usaServidor(session);
        const tablas=invitado?["config"]:["solicitudes","tareas","inventario","mantenciones","inspecciones","correos","config","usuarios"];
        const resp=await Promise.allSettled(tablas.map(t=>dbGet(t)));
        const leido={}; const fallas=[];
        tablas.forEach((t,i)=>{ if(resp[i].status==="fulfilled") leido[t]=resp[i].value; else { fallas.push(t); console.warn("No se pudo leer",t,resp[i].reason); } });
        const rR=leido.solicitudes,rT=leido.tareas,rI=leido.inventario,rM=leido.mantenciones,rIn=leido.inspecciones,rE=leido.correos,rCfg=leido.config,rU=leido.usuarios;
        // El administrador mantiene al día la tabla de roles que usan las reglas de seguridad
        if(Array.isArray(rU)&&["Administrador","Administrador Edificio"].includes(session.rol)) Promise.allSettled(rU.filter(Boolean).map(syncRol)).then(rs=>{const f=rs.filter(x=>x.status==="rejected").length;if(f)console.warn("roles sin sincronizar:",f);});
        if(!invitado&&fallas.length) showToast(fallas.includes("solicitudes")?"No se pudieron cargar las solicitudes. Revisa tu conexión y vuelve a entrar.":"No se pudo cargar parte de la información ("+fallas.join(", ")+").","error");
        if(Array.isArray(rR)) setReqs(rR.filter(Boolean).map(r=>normReq(aplanar(r))));
        if(Array.isArray(rT)) setTasks(rT.filter(Boolean).map(r=>normTask(aplanar(r))));
        if(Array.isArray(rI)) setInv(rI.filter(Boolean).map(aplanar));
        if(Array.isArray(rM)) setMant(rM.filter(Boolean).map(r=>normMant(aplanar(r))));
        if(Array.isArray(rIn)) setInsp(rIn.filter(Boolean).map(r=>normInsp(aplanar(r))));
        if(Array.isArray(rE)) setEmails(rE.filter(Boolean).map(aplanar).sort((a,b)=>new Date(b.date||0)-new Date(a.date||0)));
        if(Array.isArray(rU)) setUsuarios(rU);
        // config guardado como doc "main" con campos directos
        if(Array.isArray(rCfg)) {
          const cfg = rCfg.find(c=>c && (c.towers||c.cats||c.resps||c.equipos)) || rCfg[0];
          // Los cambios hechos en Configuración se guardan en documentos propios {key,data}; tienen prioridad
          const propio=k=>{const d=rCfg.find(c=>c&&c.key===k&&Array.isArray(c.data));return d?d.data:null;};
          const val=k=>propio(k)||(cfg&&Array.isArray(cfg[k])?cfg[k]:null);
          if(val("cats")) setCats(val("cats"));
          if(val("towers")) setTowers(val("towers"));
          if(val("equipos")) setEquipos(val("equipos"));
          if(val("certs")) setCerts(val("certs"));
        }
      }catch(ex){console.error("load error",ex);if(!usaServidor(session))showToast("No se pudieron cargar los datos. Revisa tu conexión y vuelve a entrar.","error");}
      finally{setDataLoading(false);}
    })();
  },[session]);

  // Los recordatorios diarios los maneja el cron de GitHub Actions (api/cron-recordatorios.js)
  // No se envían correos desde el frontend para evitar duplicados al abrir la app.

  // Se guarda con los campos directos en el documento (igual que se leen) y se elimina el antiguo campo "data"
  const persist=async(table,item)=>{if(!item||item.id==null||item.id==="")return;try{await setDoc(doc(fbDb,table,String(item.id)),{...JSON.parse(JSON.stringify(item)),data:deleteField()},{merge:true});}catch(ex){console.error("persist error",table,ex);showToast("No se pudo guardar el cambio. Revisa tu conexión e intenta de nuevo.","error");}};
  const persistCfg=async(key,data)=>{try{await dbUpsert("config",{key,data});}catch(ex){console.error("persistCfg",key,ex);showToast("No se pudo guardar la configuración. Revisa tu conexión e intenta de nuevo.","error");}};

  const mkDB=(setter,table)=>updater=>setter(prev=>{
    const next=typeof updater==="function"?updater(prev):updater;
    next.forEach(item=>{const old=prev.find(x=>x.id===item.id);if(!old||JSON.stringify(old)!==JSON.stringify(item))persist(table,item);});
    return next;
  });
  const mkDBDel=(setter,table)=>{
    const set=mkDB(setter,table);
    const del=async id=>{setter(prev=>prev.filter(x=>x.id!==id));try{await dbDelete(table,"id=eq."+id);}catch(ex){console.error("eliminar",table,id,ex);showToast("No se pudo eliminar en el servidor; al recargar puede volver a aparecer.","error");}};
    return {set,del};
  };

  const reqsDB=mkDBDel(setReqs,"solicitudes");
  const tasksDB=mkDBDel(setTasks,"tareas");
  const setReqsDB=reqsDB.set;
  const deleteReq=async(id)=>{
    const related=tasks.filter(t=>t.requestId===id).map(t=>t.id);
    setReqs(prev=>prev.filter(x=>x.id!==id));
    try{await dbDelete("solicitudes","id=eq."+id);}catch(ex){console.error("eliminar solicitud",id,ex);showToast("No se pudo eliminar la solicitud en el servidor; al recargar puede volver a aparecer.","error");}
    setTasks(prev=>prev.filter(x=>!related.includes(x.id)));
    for(const tid of related){try{await dbDelete("tareas","id=eq."+tid);}catch(ex){console.error("eliminar orden",tid,ex);}}
  };
  const setTasksDB=tasksDB.set;
  const deleteTask=tasksDB.del;
  const setInvDB=mkDB(setInv,"inventario");
  const setMantDB=mkDB(setMant,"mantenciones");
  const setInspDB=mkDB(setInsp,"inspecciones");
  const setCatsDB=updater=>setCats(prev=>{const next=typeof updater==="function"?updater(prev):updater;persistCfg("cats",next);return next;});
  const setTowersDB=updater=>setTowers(prev=>{const next=typeof updater==="function"?updater(prev):updater;persistCfg("towers",next);return next;});
  const setEquiposDB=updater=>setEquipos(prev=>{const next=typeof updater==="function"?updater(prev):updater;persistCfg("equipos",next);return next;});
  const setCertsDB=updater=>setCerts(prev=>{const next=typeof updater==="function"?updater(prev):updater;persistCfg("certs",next);return next;});

  const addEmail=async log=>{
    const item={id:"e"+uid(),...log};
    setEmails(p=>[item,...p]);
    if(!usaServidor(session)) try{await setDoc(doc(fbDb,"correos",String(item.id)),{...JSON.parse(JSON.stringify(item)),request_id:item.requestId||""},{merge:true});}catch(_){}
    // Enviar mail en background sin bloquear
    sendMail(log.to, log.subject, log.body).catch(ex=>console.warn("addEmail sendMail",ex));
  };

  // Cuando el ejecutor completa todas las órdenes de una solicitud «En proceso», la solicitud pasa sola a
  // «Cierre» (Resuelta = lista para revisar) y se avisa a la administración. Cerrarla sigue siendo de la administración.
  const autoCierreRef=useRef(new Set());
  useEffect(()=>{
    if(!session||usaServidor(session)||!reqs.length) return;
    reqs.forEach(r=>{
      if(r.status!=="En proceso"||autoCierreRef.current.has(r.id)) return;
      const ts=tasks.filter(t=>t.requestId===r.id&&t.status!=="Cancelada");
      if(!ts.length||!ts.every(t=>t.status==="Completada")) return;
      autoCierreRef.current.add(r.id);
      const now=new Date().toISOString();
      const upd={...r,status:"Resuelta",history:[...(r.history||[]),{date:now,user:"Sistema",action:"Órdenes de trabajo completadas",from:"En proceso",to:"Resuelta",note:"Lista para revisión y cierre"}]};
      setReqsDB(p=>p.map(x=>x.id===r.id?upd:x));
      setSelReq(prev=>prev&&prev.id===r.id?upd:prev);
      usuarios.filter(u=>u.active&&(u.rol==="Administrador"||u.rol==="Administrador Edificio")&&u.email&&u.email.includes("@")).forEach(u=>
        addEmail({requestId:r.id,date:now,to:u.email,subject:"[CondoAdmin] "+r.code+" lista para cerrar",type:"Aviso interno",status:"Enviado",
          body:"Hola "+u.nombre+",\n\nSe completaron todas las órdenes de trabajo de la solicitud "+r.code+(r.category?" ("+r.category+")":"")+".\nRevisa el informe y las fotos y ciérrala en CondoAdmin:\n"+SITE_URL+"\n\n— CondoAdmin"}));
    });
  },[tasks,reqs]);

  // Al cerrar (o rechazar) una solicitud, sus órdenes que seguían pendientes se cancelan:
  // así no quedan órdenes "abiertas" de un trabajo que ya se dio por terminado.
  useEffect(()=>{
    if(!session||usaServidor(session)||!reqs.length||!tasks.length) return;
    const cerradas=new Map(reqs.filter(r=>r.status==="Cerrada"||r.status==="Rechazada").map(r=>[r.id,r]));
    const pend=tasks.filter(t=>cerradas.has(t.requestId)&&t.status!=="Completada"&&t.status!=="Cancelada");
    if(!pend.length) return;
    const ids=new Set(pend.map(t=>t.id)), now=new Date().toISOString();
    setTasksDB(p=>p.map(t=>ids.has(t.id)?{...t,status:"Cancelada",canceladaEl:now,
      comments:[...(t.comments||[]),{id:"c"+uid(),user:"Sistema",date:now,text:"Orden cancelada: la solicitud "+(cerradas.get(t.requestId).code||"")+" se "+(cerradas.get(t.requestId).status==="Rechazada"?"rechazó":"cerró")+" sin que la orden se completara."}]}:t));
  },[tasks,reqs]);

  const openReq=r=>{setSelReq(r);setView("detail");setNavOpen(false);};

  const respList=usuarios.length?[...usuarios.filter(u=>u.active&&u.rol!=="Residente").map(u=>u.nombre),"Sin asignar"]:["Sin asignar"];
  const respAssign=usuarios.length?usuarios.filter(u=>u.active&&u.rol!=="Residente").map(u=>u.nombre):[];

  const _reqIds=new Set(reqs.map(r=>r.id));
  const nAbiertas=reqs.filter(esAbierta).length;
  const nOrdVenc=tasks.filter(t=>_reqIds.has(t.requestId)&&tareaPend(t)&&diffDue(t)<0).length;
  const nMantVenc=mant.filter(m=>getMantStatus(m)==="Vencida").length;
  const navItems=[
    {id:"dashboard",grupo:"Operación",label:"Inicio",icon:"🏠"},
    {id:"mis_reqs",grupo:"Operación",label:"Mis Solicitudes",icon:"📋"},
    {id:"requests",grupo:"Operación",label:"Solicitudes",icon:"📋",badge:nAbiertas,badgeTitle:"Solicitudes abiertas"},
    {id:"tasks",grupo:"Operación",label:"Órdenes de trabajo",icon:"🛠️",badge:nOrdVenc,badgeRed:true,badgeTitle:"Órdenes vencidas sin informe"},
    {id:"misolicitudes",grupo:"Operación",label:"Mis Órdenes",icon:"✅"},{id:"inspections",grupo:"Operación",label:"Novedades",icon:"📝"},{id:"inventory",grupo:"Edificio",label:"Inventario",icon:"📦"},
    {id:"mantencion",grupo:"Edificio",label:"Mantención",icon:"🔧",badge:nMantVenc,badgeRed:true,badgeTitle:"Mantenciones vencidas"},
    {id:"emails",grupo:"Sistema",label:"Correos enviados",icon:"✉️"},{id:"emergencia",grupo:"Edificio",label:"Plan de emergencia",icon:"🆘"},{id:"comprobantes",grupo:"Administración",label:"Comprobantes y controles",icon:"🧾"},{id:"parking",grupo:"Administración",label:"Parking",icon:"🅿️"},{id:"copropietarios",grupo:"Administración",label:"Registro de copropietarios",icon:"👥"},{id:"permisos",badge:(permisosLista||[]).filter(p=>p.estado==="recibida").length,badgeRed:true,badgeTitle:"Solicitudes de permiso por revisar",grupo:"Administración",label:"Permisos y formularios",icon:"📝"},{id:"cobranza",grupo:"Administración",label:"Cobranza",icon:"💰"},{id:"reports",grupo:"Sistema",label:"Reportes",icon:"📊"},{id:"config",grupo:"Sistema",label:"Configuración",icon:"⚙️"},
  ].filter(n=>{
    if(n.id==="config"&&!can(er,"manageConfig")) return false;
    if(n.id==="emails"&&!can(er,"viewEmails")) return false;
    if(n.id==="reports"&&!can(er,"viewReports")&&er!=="Comite") return false;
    if(n.id==="inspections"&&!can(er,"inspection")&&!can(er,"inspectionRead")) return false;
    if(n.id==="inventory"&&!can(er,"inventory")&&!can(er,"inventoryRead")) return false;
    if(n.id==="mantencion"&&!can(er,"mantencion")&&!can(er,"mantRead")) return false;
    if(n.id==="misolicitudes"&&er==="Residente") return false;
    if(n.id==="mis_reqs"&&er!=="Residente") return false;
    if(n.id==="tasks"&&er==="Proveedor") return false;
    if(n.id==="dashboard"&&(er==="Proveedor"||er==="Residente")) return false;
    if(n.id==="requests"&&er==="Residente") return false;
    if(n.id==="tasks"&&er==="Residente") return false;
    if(n.id==="emergencia"&&!["Administrador","Administrador Edificio","Comite","Conserjeria"].includes(er)) return false;
    if((n.id==="comprobantes"||n.id==="parking")&&!["Administrador","Administrador Edificio"].includes(er)) return false;
    if(n.id==="copropietarios"&&!["Administrador","Administrador Edificio","Comite"].includes(er)) return false;
    if(n.id==="permisos"&&!["Administrador","Administrador Edificio","Conserjeria"].includes(er)) return false;
    if(n.id==="cobranza"&&!["Administrador","Administrador Edificio","Conserjeria","Comite"].includes(er)) return false;
    return true;
  });

  // Interceptar botón atrás del navegador
  useEffect(()=>{
    if(!session) return;
    const onPop=ev=>{
      ev.preventDefault();
      if(view==="detail"){ setView(er==="Residente"?"mis_reqs":"requests"); setSelReq(null); }
      else if(view!=="dashboard"){ setView("dashboard"); }
      // Siempre empujar estado para evitar salir
      window.history.pushState(null,"",window.location.href);
    };
    window.history.pushState(null,"",window.location.href);
    window.addEventListener("popstate",onPop);
    return()=>window.removeEventListener("popstate",onPop);
  },[session,view]);

  if(loading) return <Loader/>;
  if(!session) return <LoginScreen onLogin={handleLogin}/>;

  const esAdm=["Administrador","Administrador Edificio"].includes(er);
  const barra=[{id:"dashboard",icon:"🏠",label:"Inicio"},{id:"requests",icon:"📋",label:"Solicitudes"},
    esAdm?{id:"parking",icon:"🅿️",label:"Parking"}:{id:er==="Proveedor"?"provider":"tasks",icon:"🛠️",label:"Órdenes"}].filter(b=>b.id==="parking"||navItems.some(n=>n.id===b.id));
  return(
    <div style={{display:"flex",flexDirection:"column",height:"100vh",fontFamily:"Inter,system-ui,sans-serif",background:"#F4F5F7",color:"#101828",overflow:"hidden"}}>
      {mob&&!usaServidor(session)&&!navOpen&&(
        <div style={{position:"fixed",left:0,right:0,bottom:0,zIndex:45,background:"#fff",borderTop:"1px solid #E4E7EC",display:"flex",paddingBottom:"env(safe-area-inset-bottom)"}}>
          {barra.map(b=>(
            <button key={b.id} onClick={()=>setView(b.id)} style={{flex:1,background:"none",border:"none",padding:"8px 0 6px",cursor:"pointer",color:(view===b.id||(view==="detail"&&b.id==="requests"))?"#1E3A5F":"#475467",fontWeight:(view===b.id)?700:500,minHeight:52,fontFamily:"inherit"}}>
              <div style={{fontSize:20}}>{b.icon}</div><div style={{fontSize:11}}>{b.label}</div></button>))}
          <button onClick={()=>setNavOpen(true)} style={{flex:1,background:"none",border:"none",padding:"8px 0 6px",cursor:"pointer",color:"#475467",minHeight:52,fontFamily:"inherit"}}>
            <div style={{fontSize:20}}>☰</div><div style={{fontSize:11}}>Más</div></button>
        </div>)}
      {viewAs&&<div style={{background:"#7c3aed",color:"#fff",padding:"8px 16px",display:"flex",alignItems:"center",justifyContent:"space-between",flexShrink:0,zIndex:100,fontSize:13}}><span>Visualizando como: <strong>{viewAs}</strong></span><button style={{...BG(true),color:"#fff"}} onClick={()=>{setViewAs(null);setView("dashboard");}}>Salir</button></div>}
      {mob&&<div style={{background:"#fff",borderBottom:"1px solid #E4E7EC",padding:"10px 14px",display:"flex",alignItems:"center",justifyContent:"space-between",flexShrink:0,zIndex:60}}><div onClick={()=>{setView(er==="Proveedor"?"provider":"dashboard");setNavOpen(false);}} style={{display:"flex",alignItems:"center",gap:9,color:"#101828",fontWeight:700,fontSize:16,cursor:"pointer"}}><span style={{width:30,height:30,borderRadius:8,background:"#1E3A5F",color:"#fff",display:"inline-flex",alignItems:"center",justifyContent:"center",fontSize:14}}>C</span>CondoAdmin</div><div style={{display:"flex",gap:8,alignItems:"center"}}><span style={bdg("#1E3A5F","#EEF2F7")}>{er}</span><button aria-label={navOpen?"Cerrar menú":"Abrir menú"} style={{width:44,height:44,borderRadius:10,background:"#fff",border:"1px solid #E4E7EC",color:"#344054",fontSize:20,cursor:"pointer"}} onClick={()=>setNavOpen(p=>!p)}>{navOpen?"✕":"☰"}</button></div></div>}
      <div style={{display:"flex",flex:1,overflow:"hidden",position:"relative"}}>
        {mob&&navOpen&&<div style={{position:"fixed",inset:0,background:"rgba(0,0,0,.4)",zIndex:49}} onClick={()=>setNavOpen(false)}/>}
        {(!mob||navOpen)&&(
          <Sidebar navItems={navItems} view={view} session={session} viewAs={viewAs} setViewAs={setViewAs} setView={setView} setNavOpen={setNavOpen} handleLogout={handleLogout} irAlMenu={irAlMenu} er={er} mob={mob}/>
        )}
        <div style={{flex:1,display:"flex",flexDirection:"column",overflow:"hidden",minWidth:0}}>
          <div style={{background:"#fff",borderBottom:"1px solid #E4E7EC",padding:mob?"10px 14px":"14px 28px",display:"flex",alignItems:"center",justifyContent:"space-between",flexShrink:0,gap:8}}>
            <div style={{minWidth:0}}>
              <div style={{fontWeight:700,fontSize:mob?16:20,letterSpacing:"-.01em",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{view==="detail"?(selReq?"Solicitud "+selReq.code:"Detalle"):(navItems.find(n=>n.id===view)||{label:view}).label}</div>
              {!mob&&<div style={{color:"#475467",fontSize:12,marginTop:2}}>{new Date().toLocaleDateString("es-CL",{weekday:"long",day:"numeric",month:"long",year:"numeric"})}</div>}
            </div>
            <div style={{display:"flex",gap:6,alignItems:"center",flexShrink:0}}>
              {can(er,"create")&&!viewAs&&!["parking","permisos","copropietarios","comprobantes"].includes(view)&&<button style={BP(mob)} onClick={()=>setShowNew(true)}>{mob?"+ Sol.":"+ Nueva Solicitud"}</button>}
              {!mob&&<span style={{...bdg(viewAs?"#fff":"#1E3A5F",viewAs?"#7c3aed":"#EEF2F7"),fontSize:12,padding:"6px 11px"}}>{er}</span>}
            </div>
          </div>
          <div style={{flex:1,overflowY:"auto",padding:mob?"14px":"24px 28px",paddingBottom:mob&&!usaServidor(session)?80:undefined}}>
            {dataLoading&&<div style={{display:"flex",alignItems:"center",gap:10,padding:"10px 12px",marginBottom:12,background:"#eff6ff",border:"1px solid #bfdbfe",borderRadius:8,fontSize:13,color:"#1d4ed8"}}><div style={{width:16,height:16,border:"3px solid #bfdbfe",borderTop:"3px solid #3b82f6",borderRadius:"50%",animation:"spin 1s linear infinite"}}/>Cargando información...<style>{"@keyframes spin{to{transform:rotate(360deg)}}"}</style></div>}
            {view==="dashboard"&&er==="Residente"&&<ResidenteReqs reqs={reqs} tasks={tasks} session={session} onOpen={openReq} onNew={()=>setShowNew(true)} mob={mob}/>}
            {view==="dashboard"&&["Administrador","Administrador Edificio"].includes(er)&&<AccesosRapidos nAbiertas={nAbiertas} nOrdVenc={nOrdVenc} setView={setView} mob={mob} permisos={permisosLista}/>}
            {view==="dashboard"&&["Administrador","Administrador Edificio"].includes(er)&&!viewAs&&<AvisosResidentesAdmin showToast={showToast}/>}
            {view==="dashboard"&&er==="Conserjeria"&&<HoyConserjeria permisos={permisosLista} setView={setView}/>}
            {view==="dashboard"&&["Administrador","Administrador Edificio","Conserjeria","Comite"].includes(er)&&!viewAs&&<CobranzaHoy setView={setView} getIdToken={async()=>fbAuth.currentUser?await fbAuth.currentUser.getIdToken():""}/>}
            {view==="dashboard"&&er!=="Residente"&&<Dashboard reqs={reqs} tasks={tasks} mant={mant} role={er} onOpen={openReq} onNew={()=>setShowNew(true)} mob={mob} deleteTask={deleteTask} deleteReq={deleteReq} setReqs={setReqsDB} showToast={showToast} goList={goList} addEmail={addEmail} session={session}/>}
            {view==="requests"&&<ReqList reqs={reqs} role={er} onOpen={openReq} setReqs={setReqsDB} deleteReq={deleteReq} showToast={showToast} addEmail={addEmail} mob={mob} towers={towers} respList={respList} session={session} tab={listTab} setTab={setListTab}/>}
            {view==="detail"&&selReq&&<ReqDetail req={selReq} reqs={reqs} tasks={tasks} atts={atts} emails={emails} role={er} setReqs={setReqsDB} setTasks={setTasksDB} deleteTask={deleteTask} setAtts={setAtts} addEmail={addEmail} showToast={showToast} onBack={()=>setView(er==="Residente"?"mis_reqs":"requests")} setSelReq={setSelReq} mob={mob} respList={respList} respAssign={respAssign} usuarios={usuarios} session={session}/>}
            {view==="tasks"&&<TasksView tasks={tasks} reqs={reqs} role={er} setTasks={setTasksDB} deleteTask={deleteTask} showToast={showToast} mob={mob} respAssign={respAssign} onOpen={openReq}/>}
            {view==="misolicitudes"&&<MisSolicitudes tasks={tasks} reqs={reqs} session={session} role={er} onOpen={openReq} mob={mob}/>}
            {view==="mis_reqs"&&<ResidenteReqs reqs={reqs} tasks={tasks} session={session} onOpen={openReq} onNew={()=>setShowNew(true)} mob={mob}/>}
            {view==="provider"&&<ProviderDash role={er} mob={mob} reqs={reqs} session={session}/>}
            {view==="inspections"&&<Inspections inspections={inspections} setInsp={setInspDB} reqs={reqs} setReqs={setReqsDB} showToast={showToast} role={er} mob={mob} towers={towers}/>}
            {view==="inventory"&&<InvView inventory={inventory} setInv={setInvDB} reqs={reqs} role={er} showToast={showToast} mob={mob}/>}
            {view==="mantencion"&&<MantView mant={mant} setMant={setMantDB} role={er} showToast={showToast} mob={mob} respList={respList} towers={towers} equipos={equipos} setEquipos={setEquiposDB} certs={certs} setCerts={setCertsDB}/>}
            {view==="emails"&&<EmailsView logs={emails} setEmails={setEmails} role={er}/>}
            {view==="emergencia"&&<EmergenciaView role={er} showToast={showToast} mob={mob} towers={towers}/>}
            {view==="comprobantes"&&<ComprobantesView showToast={showToast} mob={mob} reqs={reqs} setReqs={setReqsDB} session={session}/>}
            {view==="copropietarios"&&<CopropietariosView showToast={showToast} mob={mob} rol={er} reqs={reqs}/>}
            {view==="cobranza"&&<CobranzaAdmin showToast={showToast} getIdToken={async()=>fbAuth.currentUser?await fbAuth.currentUser.getIdToken():""} leerRegistro={["Administrador","Administrador Edificio"].includes(er)?()=>cpPost("coprop_listar"):null}/>}
            {view==="permisos"&&<PermisosAdmin showToast={showToast} mob={mob} getIdToken={async()=>fbAuth.currentUser?await fbAuth.currentUser.getIdToken():""}/>}
            {view==="parking"&&<ParkingAdmin obtenerToken={()=>fbAuth.currentUser?.getIdToken()} email={fbAuth.currentUser?.email||""}/>}
            {view==="reports"&&<Reports reqs={reqs} tasks={tasks} inventory={inventory} mob={mob}/>}
            {view==="config"&&<ConfigView cats={cats} setCats={setCatsDB} towers={towers} setTowers={setTowersDB} equipos={equipos} setEquipos={setEquiposDB} showToast={showToast} session={session} setUsuarios={setUsuarios}/>}
          </div>
        </div>
      </div>
      {showNew&&<NewReqModal role={er} reqs={reqs} setReqs={setReqsDB} addEmail={addEmail} showToast={showToast} onClose={()=>setShowNew(false)} onOpen={openReq} cats={cats} towers={towers} session={session} usuarios={usuarios}/>}
      {toast&&<div role="status" onClick={()=>setToast(null)} style={{...alrt(toast.type),position:"fixed",bottom:20,right:16,left:mob?16:"auto",zIndex:2000,boxShadow:"0 4px 12px rgba(0,0,0,.15)",minWidth:mob?undefined:260,cursor:"pointer",fontSize:13,marginBottom:0}}>{toast.type==="error"?"⚠ ":"✓ "}{toast.msg}</div>}
    </div>
  );
}

// ── Ayudas visuales de estado ──────────────────────────────────────────────
// 4 etapas: Recepción (incluye la revisión), Asignada, En proceso y Cierre (incluye "Resuelta")
const PASOS=["Ingresada","Asignada","En proceso","Cerrada"];
const PASO_LBL={Ingresada:"Recepción","En revision":"Recepción",Asignada:"Asignada","En proceso":"En proceso",Resuelta:"Cierre",Cerrada:"Cierre"};
const pasoDe = st => st==="En revision"?"Ingresada":st==="Resuelta"?"Cerrada":st;
// Barra de avance: muestra de un vistazo en qué etapa va la solicitud
function Pasos({status,mob}){
  if(status==="Rechazada") return <div style={{...alrt("error"),marginBottom:12}}>Esta solicitud fue <strong>rechazada</strong>.</div>;
  const idx=Math.max(0,PASOS.indexOf(pasoDe(status)));
  return(
    <div style={{...card,padding:mob?"10px 8px":"12px 16px",display:"flex",alignItems:"flex-start"}}>
      {PASOS.map((p,i)=>{
        const hecho=i<idx||status==="Cerrada", actual=i===idx&&status!=="Cerrada";
        const col=hecho?"#10b981":actual?"#3b82f6":"#D0D5DD";
        return(
          <div key={p} style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",position:"relative",minWidth:0}}>
            {i>0&&<div style={{position:"absolute",top:mob?9:11,right:"50%",width:"100%",height:2,background:i<=idx?"#10b981":"#E4E7EC"}}/>}
            <div style={{width:mob?20:24,height:mob?20:24,borderRadius:"50%",background:hecho||actual?col:"#fff",border:"2px solid "+col,color:"#fff",fontSize:mob?10:12,fontWeight:700,display:"flex",alignItems:"center",justifyContent:"center",position:"relative",zIndex:1,boxShadow:actual?"0 0 0 4px #dbeafe":"none"}}>{hecho?"✓":actual?i+1:""}</div>
            <div style={{fontSize:mob?9:11,marginTop:4,textAlign:"center",color:actual?"#1d4ed8":hecho?"#475467":"#667085",fontWeight:actual?700:400,lineHeight:1.2}}>{PASO_LBL[p]}</div>
          </div>
        );
      })}
    </div>
  );
}
// Barra de etapas seleccionable (personal): tocar una etapa muestra su panel
function PasosSel({status,sel,onSel,mob}){
  const idx=Math.max(0,PASOS.indexOf(pasoDe(status)));
  return(
    <div style={{...card,padding:mob?"10px 6px":"12px 16px",display:"flex",alignItems:"flex-start",marginBottom:8}}>
      {PASOS.map((p,i)=>{
        const hecho=i<idx||status==="Cerrada", actual=i===idx&&status!=="Cerrada", elegido=p===sel;
        const col=hecho?"#10b981":actual?"#3b82f6":"#D0D5DD";
        return(
          <button key={p} type="button" onClick={()=>onSel(p)} title={"Ver etapa "+PASO_LBL[p]} style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",position:"relative",minWidth:0,background:"none",border:"none",padding:"2px 0 4px",cursor:"pointer",borderBottom:"3px solid "+(elegido?"#101828":"transparent")}}>
            {i>0&&<div style={{position:"absolute",top:mob?11:13,right:"50%",width:"100%",height:2,background:i<=idx?"#10b981":"#E4E7EC"}}/>}
            <div style={{width:mob?20:24,height:mob?20:24,borderRadius:"50%",background:hecho||actual?col:"#fff",border:"2px solid "+col,color:"#fff",fontSize:mob?10:12,fontWeight:700,display:"flex",alignItems:"center",justifyContent:"center",position:"relative",zIndex:1,boxShadow:elegido?"0 0 0 4px #E4E7EC":actual?"0 0 0 4px #dbeafe":"none"}}>{hecho?"✓":actual?i+1:""}</div>
            <div style={{fontSize:mob?9:11,marginTop:4,textAlign:"center",color:elegido?"#101828":actual?"#1d4ed8":hecho?"#475467":"#667085",fontWeight:elegido||actual?700:400,lineHeight:1.2}}>{PASO_LBL[p]}</div>
          </button>
        );
      })}
    </div>
  );
}
// Explica en palabras simples qué pasa con la solicitud y qué viene ahora
const sigPaso=(r,role,nPend)=>{
  const sinAs=!r.assignedTo||r.assignedTo==="Sin asignar";
  if(role==="Residente") return ({
    Ingresada:"Recibimos tu solicitud. La administración la revisará pronto.",
    "En revision":"La administración está revisando tu solicitud.",
    Asignada:"Tu solicitud ya tiene un responsable"+(sinAs?"":": "+r.assignedTo)+".",
    "En proceso":"Se está trabajando en la solución.",
    Resuelta:"El trabajo fue realizado. Falta la revisión final de la administración.",
    Cerrada:"Solicitud cerrada.",
    Rechazada:"La solicitud fue rechazada. Revisa los comentarios para conocer el motivo.",
  })[r.status]||null;
  if(!esAbierta(r)) return null;
  if(can(role,"assign")&&sinAs) return "Siguiente paso: asigna un responsable.";
  if(can(role,"closeCases")&&r.status==="Resuelta") return "Siguiente paso: revisa el trabajo y cierra la solicitud.";
  if(nPend>0) return "Hay "+nPend+" orden"+(nPend>1?"es":"")+" de trabajo sin informe de cierre.";
  if(can(role,"createTask")&&r.status==="Asignada") return "Siguiente paso: crea una orden de trabajo para "+r.assignedTo+".";
  return null;
};

// ── Mis datos: derechos del titular (Ley 21.719, arts. 4 a 11) ─────────────
const TIPOS_DER=[
  {id:"rectificacion",label:"✏️ Corregir mis datos",ayuda:"Indica qué dato está mal y cuál es el correcto."},
  {id:"supresion",label:"🗑️ Eliminar mis datos",ayuda:"Indica qué datos quieres que eliminemos. Los que la ley obliga a conservar (registro de copropietarios, Ley 21.442) se mantendrán y te explicaremos por qué."},
  {id:"retiro_consentimiento",label:"♿ Retirar autorización de datos de salud",ayuda:"Dejaremos de usar los datos de discapacidad, movilidad reducida y electrodependencia de tu unidad."},
  {id:"oposicion",label:"✋ Oponerme a un uso de mis datos",ayuda:"Indica qué uso no autorizas y por qué."},
  {id:"otro",label:"❓ Otra consulta",ayuda:"Escribe tu consulta sobre tus datos personales."},
];
const etiquetaCampo=k=>({prop_nombre:"Nombre propietario",prop_rut:"RUT propietario",prop_fnac:"Fecha nacimiento propietario",prop_nac:"Nacionalidad propietario",prop_tel:"Teléfono propietario",prop_mail:"Correo propietario",conyuge_nombre:"Cónyuge o pareja",conyuge_rut:"RUT cónyuge",uso:"Uso de la unidad",resid_principal:"Residencia principal del dueño",res_nombre:"Nombre residente",res_rut:"RUT residente",res_fnac:"Fecha nacimiento residente",res_nac:"Nacionalidad residente",res_tel:"Teléfono residente",res_mail:"Correo residente",n_res:"Residentes",n_disc:"Con discapacidad",n_movred:"Con movilidad reducida",n_nohisp:"No hispanoparlantes",n_electro:"Electrodependientes",n_menores:"Menores de edad",n_adultos:"Adultos mayores",mascota:"Mascota",masc_tipo:"Tipo de mascota",masc_det:"Mascota (nombre y color)",masc_reg:"Registro Nacional de Mascotas",em_nombre:"Contacto de emergencia",em_par:"Parentesco",em_tel:"Teléfono de emergencia",consent_salud:"Autoriza datos de salud",consent_salud_fecha:"Fecha de autorización",nota:"Nota",direccion:"Dirección",depto:"Unidad",estado:"Estado del registro",anio:"Año"}[k]||k);
// Convierte el registro (con mapas anidados) en filas etiqueta/valor
const filasDe=(o,pre="")=>{const out=[];for(const [k,v] of Object.entries(o||{})){if(v==null||v==="")continue;if(typeof v==="object"&&!Array.isArray(v))out.push(...filasDe(v,pre));else out.push([etiquetaCampo(k),Array.isArray(v)?v.join(", "):String(v)]);}return out;};

function MisDatos({session,acc,mob,showToast}){
  const conCuenta=!!session?.email&&!esInvitado(session);
  const [abierto,setAbierto]=useState(false);
  const [datos,setDatos]=useState(null);
  const [cargando,setCargando]=useState(false);
  const [err,setErr]=useState("");
  const [tipo,setTipo]=useState(null);
  const [detalle,setDetalle]=useState("");
  const [enviando,setEnviando]=useState(false);
  const [ok,setOk]=useState("");
  const cred=async()=>conCuenta?{idToken:await fbAuth.currentUser?.getIdToken()}:{email:acc&&acc.email,sesion:acc&&acc.sesion};
  const cargar=async()=>{
    setCargando(true); setErr("");
    try{ const r=await apiPost("/api/datos",{accion:"mis_datos",...(await cred())}); if(r.ok) setDatos(r); else setErr(r.error||"No se pudieron cargar tus datos."); }
    catch(_){ setErr("No se pudieron cargar tus datos. Revisa tu conexión."); }
    setCargando(false);
  };
  const abrir=()=>{ setAbierto(a=>!a); if(!datos&&!cargando) cargar(); };
  const descargar=()=>{
    const a=document.createElement("a");
    a.href=URL.createObjectURL(new Blob([JSON.stringify({titular:datos.email,generado:datos.generado,registro_copropietarios:datos.registros,solicitudes:datos.solicitudes,solicitudes_de_derechos:datos.derechos},null,2)],{type:"application/json"}));
    a.download="mis_datos_"+hoyISO()+".json"; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };
  const enviar=async()=>{
    if(detalle.trim().length<5){setErr("Cuéntanos qué necesitas.");return;}
    setEnviando(true); setErr("");
    try{
      const r=await apiPost("/api/datos",{accion:"ejercer",tipo:tipo.id,detalle:detalle.trim(),...(await cred())});
      if(r.ok){ setOk("Recibimos tu solicitud "+r.id+". Te responderemos a más tardar el "+fmtD(r.vence)+" y te llegó una confirmación por correo."); setTipo(null); setDetalle(""); cargar(); }
      else setErr(r.error||"No se pudo enviar.");
    }catch(_){ setErr("No se pudo enviar. Revisa tu conexión."); }
    setEnviando(false);
  };
  return(
    <div style={{...card,marginTop:14}}>
      <div onClick={abrir} style={{display:"flex",justifyContent:"space-between",alignItems:"center",cursor:"pointer"}}>
        <div><div style={{fontWeight:700,fontSize:14}}>🔒 Mis datos personales</div><div style={{fontSize:12,color:"#475467"}}>Ver, descargar, corregir o pedir que eliminemos tus datos</div></div>
        <span style={{color:"#667085"}}>{abierto?"▲":"▼"}</span>
      </div>
      {abierto&&(
        <div style={{marginTop:12}}>
          {ok&&<div style={alrt("success")}>{ok}</div>}
          {err&&<div style={alrt("error")}>{err}</div>}
          {cargando&&<div style={{fontSize:13,color:"#475467"}}>Cargando...</div>}
          {datos&&(
            <div>
              <div style={{fontWeight:600,fontSize:13,marginBottom:6}}>Registro de copropietarios</div>
              {datos.registros.length===0?<div style={{fontSize:12,color:"#667085",marginBottom:10}}>No encontramos un registro con {datos.email}.</div>:datos.registros.map((reg,i)=>(
                <div key={i} style={{border:"1px solid #E4E7EC",borderRadius:8,padding:"6px 10px",marginBottom:10}}>{filasDe(reg).map(([l,v],j)=><IR key={j} l={l} v={v}/>)}</div>
              ))}
              <div style={{fontWeight:600,fontSize:13,margin:"6px 0"}}>Solicitudes ingresadas: {datos.solicitudes.length}</div>
              {datos.derechos.length>0&&(
                <div style={{marginTop:8}}>
                  <div style={{fontWeight:600,fontSize:13,marginBottom:4}}>Mis solicitudes sobre datos personales</div>
                  {datos.derechos.map((d,i)=><div key={i} style={{fontSize:12,padding:"4px 0",borderBottom:"1px solid #F2F4F7"}}><b>{d.tipo}</b> · {fmtD(d.fecha)} · <span style={{color:d.estado==="Respondida"?"#16a34a":"#d97706"}}>{d.estado}</span>{d.respuesta&&<div style={{color:"#475467"}}>{d.respuesta}</div>}</div>)}
                </div>
              )}
              <div style={{display:"flex",gap:8,flexWrap:"wrap",margin:"12px 0"}}>
                <button style={BS(true)} onClick={descargar}>⬇ Descargar mis datos</button>
                <button style={BS(true)} onClick={()=>window.open("https://com12norte.github.io/administracion-edificio/copropietario.html","_blank")}>📇 Actualizar registro</button>
              </div>
              {!tipo?(
                <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>{TIPOS_DER.map(t=><button key={t.id} style={BG(true)} onClick={()=>{setTipo(t);setOk("");setErr("");}}>{t.label}</button>)}</div>
              ):(
                <div style={{background:"#F9FAFB",border:"1px solid #E4E7EC",borderRadius:8,padding:10}}>
                  <div style={{fontWeight:600,fontSize:13}}>{tipo.label}</div>
                  <div style={{fontSize:12,color:"#475467",margin:"2px 0 6px"}}>{tipo.ayuda}</div>
                  <textarea style={{...inp,height:80,fontFamily:"inherit",fontSize:mob?16:13}} value={detalle} onChange={ev=>setDetalle(ev.target.value)}/>
                  <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:8}}>
                    <button style={BS(true)} onClick={()=>{setTipo(null);setDetalle("");}} disabled={enviando}>Cancelar</button>
                    <button style={{...BP(true),opacity:enviando?.7:1}} onClick={enviar} disabled={enviando}>{enviando?"Enviando...":"Enviar solicitud"}</button>
                  </div>
                  <div style={{fontSize:11,color:"#667085",marginTop:6}}>Respondemos dentro de 30 días corridos. Es gratuito.</div>
                </div>
              )}
              <div style={{fontSize:11,color:"#667085",marginTop:10}}><a href="/privacidad.html" target="_blank" rel="noreferrer" style={{color:"#3b82f6"}}>Política de privacidad</a></div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Bandeja de solicitudes sobre datos personales (administración) ─────────
function DerechosAdmin({showToast}){
  const [lista,setLista]=useState(null);
  const [err,setErr]=useState("");
  const [sel,setSel]=useState(null);
  const [resp,setResp]=useState("");
  const [busy,setBusy]=useState(false);
  const tok=async()=>({idToken:await fbAuth.currentUser?.getIdToken()});
  const cargar=async()=>{ setErr(""); try{ const r=await apiPost("/api/datos",{accion:"derechos",...(await tok())}); if(r.ok) setLista(r.lista); else setErr(r.error||"No se pudo cargar"); }catch(_){ setErr("No se pudo cargar"); } };
  useEffect(()=>{cargar();},[]);
  const responder=async estado=>{
    setBusy(true);
    try{ const r=await apiPost("/api/datos",{accion:"derecho_responder",id:sel.id,respuesta:resp,estado,...(await tok())});
      if(r.ok){ showToast(estado==="En revisión"?"Marcada en revisión":"Respuesta enviada al titular"+(r.correo?"":" (el correo no salió: avísale por otro medio)")); setSel(null); setResp(""); cargar(); }
      else showToast(r.error||"No se pudo guardar","error"); }catch(_){ showToast("No se pudo guardar","error"); }
    setBusy(false);
  };
  if(err) return <div style={alrt("error")}>{err}</div>;
  if(!lista) return <Empty msg="Cargando..."/>;
  const pend=lista.filter(d=>d.estado==="Recibida"||d.estado==="En revisión");
  return(
    <div>
      <div style={{...alrt("info"),fontSize:12}}>Solicitudes de acceso, corrección, eliminación, oposición o retiro de consentimiento (Ley 21.719). Deben responderse en <b>30 días corridos</b> (art. 11), prorrogables una vez. El titular recibe la respuesta por correo.</div>
      {lista.length===0?<Empty msg="No hay solicitudes."/>:lista.map(d=>{
        const dias=Math.ceil((new Date(d.vence)-Date.now())/86400000);
        const abierta=d.estado==="Recibida"||d.estado==="En revisión";
        return(
          <div key={d.id} style={{...card,padding:12,marginBottom:8,borderLeft:"4px solid "+(abierta?(dias<0?"#ef4444":dias<=7?"#f59e0b":"#3b82f6"):"#10b981")}}>
            <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
              <div style={{minWidth:0}}><div style={{fontWeight:700,fontSize:13}}>{d.tipoTxt}</div><div style={{fontSize:11,color:"#475467"}}>{d.id} · {d.email} · {fmtD(d.fecha)}</div></div>
              <div style={{textAlign:"right"}}><span style={bdg(abierta?"#1d4ed8":"#16a34a",abierta?"#dbeafe":"#f0fdf4")}>{d.estado}</span>{abierta&&<div style={{fontSize:11,fontWeight:700,color:dias<0?"#D92D20":dias<=7?"#d97706":"#475467",marginTop:3}}>{dias<0?"Plazo vencido hace "+Math.abs(dias)+" días":"Responder en "+dias+" días"}</div>}</div>
            </div>
            <div style={{fontSize:13,color:"#344054",marginTop:6,whiteSpace:"pre-wrap"}}>{d.detalle}</div>
            {d.respuesta&&<div style={{fontSize:12,color:"#16a34a",marginTop:6}}>Respuesta: {d.respuesta}</div>}
            {abierta&&(sel&&sel.id===d.id?(
              <div style={{marginTop:8}}>
                <textarea style={{...inp,height:80,fontFamily:"inherit"}} value={resp} onChange={ev=>setResp(ev.target.value)} placeholder="Respuesta para el titular: qué se hizo o por qué no procede."/>
                <div style={{display:"flex",gap:6,justifyContent:"flex-end",marginTop:6,flexWrap:"wrap"}}>
                  <button style={BS(true)} onClick={()=>setSel(null)} disabled={busy}>Cancelar</button>
                  <button style={BS(true)} onClick={()=>responder("En revisión")} disabled={busy}>Marcar en revisión</button>
                  <button style={BD(true)} onClick={()=>responder("Rechazada")} disabled={busy}>No procede</button>
                  <button style={BP(true)} onClick={()=>responder("Respondida")} disabled={busy}>Responder</button>
                </div>
              </div>
            ):<button style={{...BS(true),marginTop:8}} onClick={()=>{setSel(d);setResp("");}}>Responder</button>)}
          </div>
        );
      })}
      {pend.length>0&&<div style={{fontSize:11,color:"#667085"}}>{pend.length} pendiente{pend.length>1?"s":""}</div>}
    </div>
  );
}

// ── Listado para el plan de evacuación (privado) ───────────────────────────
function EvacuacionLista({towers,mob}){
  const [filas,setFilas]=useState(null);
  const [err,setErr]=useState("");
  useEffect(()=>{(async()=>{ try{ const r=await apiPost("/api/datos",{accion:"evacuacion",idToken:await fbAuth.currentUser?.getIdToken()}); if(r.ok) setFilas(r.filas); else setErr(r.error||"No se pudo cargar"); }catch(_){ setErr("No se pudo cargar"); } })();},[]);
  if(err) return <div style={alrt("error")}>{err}</div>;
  if(!filas) return <Empty msg="Cargando..."/>;
  const nombresTorre=(towers||[]).filter(t=>t.name!=="Comun").map(t=>t.name);
  const torreDe=f=>nombresTorre.find(n=>f.direccion.includes(n))||f.direccion||"Sin dirección";
  const grupos={}; filas.forEach(f=>{const t=torreDe(f);(grupos[t]=grupos[t]||[]).push(f);});
  const prior=f=>(f.discapacidad||0)+(f.movilidadReducida||0)+(f.electrodependientes||0);
  const cols=[["residentes","Resid."],["menores","Menores"],["adultosMayores","Adultos may."],["noHispanos","No hispanos"],["discapacidad","Discap."],["movilidadReducida","Mov. red."],["electrodependientes","Electrodep."]];
  const tot=k=>filas.reduce((s,f)=>s+(f[k]||0),0);
  const csv=()=>{
    const esc=v=>'"'+String(v==null?"":v).replace(/"/g,'""')+'"';
    const head=["Torre","Unidad",...cols.map(c=>c[1]),"Autoriza datos salud","Mascota"];
    const rows=Object.entries(grupos).flatMap(([t,l])=>l.map(f=>[t,f.depto,...cols.map(c=>f[c[0]]==null?"":f[c[0]]),f.consentimientoSalud,f.mascota]));
    const a=document.createElement("a"); a.href=URL.createObjectURL(new Blob(["﻿"+[head,...rows].map(r=>r.map(esc).join(";")).join("\r\n")],{type:"text/csv;charset=utf-8"}));
    a.download="evacuacion_"+hoyISO()+".csv"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };
  return(
    <div>
      <div style={{...alrt("warning"),fontSize:12}}>🔒 Contiene datos de salud. Solo para el plan de evacuación: no lo publiques, no lo pegues en conserjería y entrégalo solo al prevencionista, las brigadas, Bomberos y Carabineros. No incluye nombres.</div>
      <Grid cols={mob?2:4} mob={mob}>
        <Kpi value={filas.length} label="Unidades registradas" color="#3b82f6" mob={mob}/>
        <Kpi value={tot("residentes")} label="Residentes" color="#6366f1" mob={mob}/>
        <Kpi value={tot("discapacidad")+tot("movilidadReducida")+tot("electrodependientes")} label="Requieren ayuda para evacuar" color="#ef4444" mob={mob}/>
        <Kpi value={tot("menores")} label="Menores de edad" color="#f59e0b" mob={mob}/>
      </Grid>
      <div style={{display:"flex",gap:8,marginBottom:10}}><button style={BS(true)} onClick={csv}>⬇ Descargar (Excel)</button><button style={BS(true)} onClick={()=>window.print()}>🖨 Imprimir</button></div>
      {Object.entries(grupos).sort().map(([t,l])=>(
        <div key={t} style={{...card,overflowX:"auto"}}>
          <div style={{fontWeight:700,fontSize:13,marginBottom:6}}>Torre {t} · {l.length} unidades</div>
          <table style={tbl}><thead><tr><th style={thS}>Unidad</th>{cols.map(c=><th key={c[0]} style={thS}>{c[1]}</th>)}<th style={thS}>Salud</th></tr></thead>
            <tbody>{[...l].sort((a,b)=>prior(b)-prior(a)||String(a.depto).localeCompare(String(b.depto))).map((f,i)=>(
              <tr key={i} style={{background:prior(f)>0?"#fef2f2":""}}>
                <td style={{...tdS,fontWeight:600}}>{f.depto}</td>
                {cols.map(c=><td key={c[0]} style={{...tdS,textAlign:"center",fontWeight:f[c[0]]>0&&["discapacidad","movilidadReducida","electrodependientes"].includes(c[0])?700:400,color:f[c[0]]>0&&["discapacidad","movilidadReducida","electrodependientes"].includes(c[0])?"#D92D20":undefined}}>{f[c[0]]==null?"—":f[c[0]]}</td>)}
                <td style={{...tdS,fontSize:12,color:"#475467"}}>{f.consentimientoSalud}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ))}
      <div style={{fontSize:11,color:"#667085"}}>"—" = la unidad no autorizó el uso de datos de salud. "Sin registro" = registro anterior a la autorización separada.</div>
    </div>
  );
}

// ── Plan de emergencia, simulacros y brigadas (Ley 21.442 art. 40) ─────────
const PLAN_DEF={
  puntoEncuentro:"",
  zonasSeguras:"",
  viasEvacuacion:"",
  telefonos:[{nombre:"Bomberos",numero:"132"},{nombre:"Carabineros",numero:"133"},{nombre:"Ambulancia (SAMU)",numero:"131"},{nombre:"PDI",numero:"134"},{nombre:"Conserjería",numero:""},{nombre:"Administración",numero:""}],
  sismo:"Antes: identifica las zonas seguras de tu departamento y ten a mano linterna, radio y botiquín.\nDurante: mantén la calma, aléjate de ventanas, protégete bajo un mueble firme o junto a un muro estructural. No uses ascensores ni enciendas fósforos o velas.\nDespués: revisa si hay olor a gas, corta el gas y la luz si hay daños, y si se ordena evacuar, baja por la escalera hacia el punto de encuentro.",
  incendio:"Si ves fuego o humo, avisa a conserjería y llama a Bomberos (132).\nSal de inmediato por la escalera, nunca por el ascensor. Si hay humo, avanza agachado.\nAntes de abrir una puerta tócala con el dorso de la mano: si está caliente, no la abras.\nSi no puedes salir, cierra la puerta, tapa las rendijas con toallas mojadas y avisa por teléfono dónde estás.",
  otros:"",
  planoUrl:"",
  actualizado:"",
  revisadoPor:"",
};
const SIM_TIPOS=["Sismo","Incendio","Tsunami","Otro"];
const BRIG_FUNC=["Líder de emergencia","Evacuación","Primeros auxilios","Uso de extintores","Comunicaciones","Apoyo a personas con movilidad reducida"];
const diasDesde=f=>{const d=new Date(f);return isNaN(d)?null:Math.floor((Date.now()-d)/86400000);};

function EmergenciaView({role,showToast,mob,towers}){
  const esAdm=role==="Administrador"||role==="Administrador Edificio";
  const [tab,setTab]=useState("plan");
  const [plan,setPlan]=useState(null);
  const [sims,setSims]=useState([]);
  const [brig,setBrig]=useState([]);
  const [cargando,setCargando]=useState(true);
  const [edit,setEdit]=useState(false);
  const [f,setF]=useState(PLAN_DEF);
  const [guardando,setGuardando]=useState(false);
  const fileRef=useRef();
  const [nsim,setNsim]=useState(null);
  const [nbrig,setNbrig]=useState(null);

  useEffect(()=>{(async()=>{
    try{
      const [p,s,b]=await Promise.all(["plan","simulacros","brigadas"].map(id=>dbGetOne("emergencia",id)));
      setPlan(p?{...PLAN_DEF,...p}:null); setSims((s&&s.data)||[]); setBrig((b&&b.data)||[]);
    }catch(ex){ console.error(ex); showToast("No se pudo cargar el plan de emergencia","error"); }
    setCargando(false);
  })();},[]);

  const guardarDoc=async(id,data)=>{ await setDoc(doc(fbDb,"emergencia",id),JSON.parse(JSON.stringify(data))); };
  const guardarPlan=async()=>{
    setGuardando(true);
    try{
      const p={...f,telefonos:(f.telefonos||[]).filter(t=>t.nombre.trim()||t.numero.trim()),actualizado:new Date().toISOString()};
      if(JSON.stringify(p).length>950000){showToast("El plano es muy pesado. Sube una imagen más pequeña.","error");setGuardando(false);return;}
      await guardarDoc("plan",p); setPlan(p); setEdit(false); showToast("Plan de emergencia guardado. Ya lo ven los residentes.");
    }catch(ex){ console.error(ex); showToast("No se pudo guardar: "+((ex&&ex.message)||ex),"error"); }
    setGuardando(false);
  };
  const subirPlano=async ev=>{
    const fi=ev.target.files&&ev.target.files[0]; ev.target.value="";
    if(!fi) return;
    if(!fi.type.startsWith("image/")){showToast("Sube el plano como imagen (JPG o PNG)","error");return;}
    const url=await achicarFoto(fi,2000,0.72);
    if(!url){showToast("No se pudo leer la imagen","error");return;}
    setF(p=>({...p,planoUrl:url}));
  };
  const guardarSims=async list=>{ try{ await guardarDoc("simulacros",{data:list}); setSims(list); return true; }catch(ex){ showToast("No se pudo guardar","error"); return false; } };
  const guardarBrig=async list=>{ try{ await guardarDoc("brigadas",{data:list}); setBrig(list); return true; }catch(ex){ showToast("No se pudo guardar","error"); return false; } };

  if(cargando) return <div style={card}><Empty msg="Cargando..."/></div>;

  const dPlan=plan?diasDesde(plan.actualizado):null;
  const ultSim=[...sims].sort((a,b)=>new Date(b.fecha)-new Date(a.fecha))[0];
  const dSim=ultSim?diasDesde(ultSim.fecha):null;
  const linkPublico=SITE_URL+"/api/plan-emergencia";
  const txtArea=(k,h,ph)=><textarea style={{...inp,height:h,resize:"vertical",fontFamily:"inherit"}} value={f[k]||""} onChange={ev=>{const v=ev.target.value;setF(p=>({...p,[k]:v}));}} placeholder={ph}/>;
  const bloque=(t,v)=>v?<div style={{marginBottom:12}}><div style={{fontWeight:700,fontSize:13,marginBottom:4}}>{t}</div><div style={{fontSize:13,color:"#344054",whiteSpace:"pre-wrap",lineHeight:1.55}}>{v}</div></div>:null;

  return(
    <div>
      {/* Estado de cumplimiento */}
      <Grid cols={mob?1:3} mob={mob}>
        <Kpi value={!plan?"Sin plan":dPlan===null?"—":dPlan<=365?"Al día":"Vencido"} label={"Plan actualizado"+(plan&&plan.actualizado?" el "+fmtD(plan.actualizado):"")+" · anual"} color={!plan||dPlan>365?"#ef4444":dPlan>300?"#f59e0b":"#10b981"} mob={mob}/>
        <Kpi value={!ultSim?"Ninguno":dSim<=365?"Al día":"Vencido"} label={"Último simulacro"+(ultSim?": "+fmtD(ultSim.fecha):"")+" · anual"} color={!ultSim||dSim>365?"#ef4444":dSim>300?"#f59e0b":"#10b981"} mob={mob}/>
        <Kpi value={brig.length} label="Brigadistas registrados" color={brig.length?"#3b82f6":"#f59e0b"} mob={mob}/>
      </Grid>
      <div style={{...alrt("info"),fontSize:12}}>La Ley 21.442 (art. 40) exige actualizar el plan de evacuación al menos una vez al año, con simulacros, y entregarlo a Bomberos y Carabineros. La actualización debe firmarla un ingeniero en prevención de riesgos, el presidente del comité y el administrador.</div>

      <Tabs tabs={[{id:"plan",label:"Plan público"},{id:"evac",label:"Listado de evacuación 🔒"},{id:"sim",label:"Simulacros ("+sims.length+")"},{id:"brig",label:"Brigadas ("+brig.length+")"}]} active={tab} onChange={setTab}/>
      {tab==="evac"&&<EvacuacionLista towers={towers} mob={mob}/>}

      {tab==="plan"&&!edit&&(
        <div style={card}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:8,flexWrap:"wrap",marginBottom:10}}>
            <div style={{fontSize:12,color:"#475467"}}>Esto es lo que ven los residentes en «Plan de emergencia». No incluye datos personales.<br/><a href={linkPublico} target="_blank" rel="noreferrer" style={{color:"#3b82f6"}}>Ver como residente ↗</a></div>
            {esAdm&&<button style={BP(true)} onClick={()=>{setF(plan||PLAN_DEF);setEdit(true);}}>{plan?"✏️ Editar plan":"+ Crear plan"}</button>}
          </div>
          {!plan?<Empty msg={esAdm?"Todavía no hay plan publicado. Créalo con el botón de arriba.":"La administración aún no publica el plan."}/>:(
            <div>
              {bloque("📍 Punto de encuentro",plan.puntoEncuentro)}
              {bloque("🛡️ Zonas seguras",plan.zonasSeguras)}
              {bloque("🚪 Vías de evacuación",plan.viasEvacuacion)}
              {(plan.telefonos||[]).length>0&&<div style={{marginBottom:12}}><div style={{fontWeight:700,fontSize:13,marginBottom:4}}>📞 Teléfonos de emergencia</div>{plan.telefonos.map((t,i)=><IR key={i} l={t.nombre} v={t.numero||"—"}/>)}</div>}
              {bloque("🌎 En caso de sismo",plan.sismo)}
              {bloque("🔥 En caso de incendio",plan.incendio)}
              {bloque("ℹ️ Otras indicaciones",plan.otros)}
              {plan.planoUrl&&<div><div style={{fontWeight:700,fontSize:13,marginBottom:6}}>🗺️ Plano de evacuación</div><a href={plan.planoUrl} target="_blank" rel="noreferrer"><img src={plan.planoUrl} alt="Plano de evacuación" style={{maxWidth:"100%",borderRadius:8,border:"1px solid #E4E7EC"}}/></a></div>}
              {plan.revisadoPor&&<div style={{fontSize:11,color:"#667085",marginTop:10}}>Revisado por: {plan.revisadoPor}</div>}
            </div>
          )}
        </div>
      )}

      {tab==="plan"&&edit&&(
        <div style={card}>
          <div style={{...alrt("warning"),fontSize:12}}>Este contenido es <b>público</b>. No escribas nombres, departamentos ni datos de salud de residentes.</div>
          <div style={fg}><label style={lbl}>📍 Punto de encuentro</label>{txtArea("puntoEncuentro",50,"Ej: Plazoleta frente al acceso principal de 12 Norte")}</div>
          <div style={fg}><label style={lbl}>🛡️ Zonas seguras</label>{txtArea("zonasSeguras",60,"Ej: Junto a muros estructurales, bajo marcos de puertas…")}</div>
          <div style={fg}><label style={lbl}>🚪 Vías de evacuación</label>{txtArea("viasEvacuacion",70,"Ej: Torre 1080: escalera norte hacia el primer piso y salida por calle 12 Norte…")}</div>
          <div style={fg}><label style={lbl}>📞 Teléfonos de emergencia</label>
            {(f.telefonos||[]).map((t,i)=>(
              <div key={i} style={{display:"flex",gap:6,marginBottom:6}}>
                <input style={{...inp,flex:2}} value={t.nombre} placeholder="Nombre" onChange={ev=>{const v=ev.target.value;setF(p=>({...p,telefonos:p.telefonos.map((x,j)=>j===i?{...x,nombre:v}:x)}));}}/>
                <input style={{...inp,flex:1}} value={t.numero} placeholder="Número" onChange={ev=>{const v=ev.target.value;setF(p=>({...p,telefonos:p.telefonos.map((x,j)=>j===i?{...x,numero:v}:x)}));}}/>
                <button style={BG(true)} onClick={()=>setF(p=>({...p,telefonos:p.telefonos.filter((_,j)=>j!==i)}))}>✕</button>
              </div>
            ))}
            <button style={BS(true)} onClick={()=>setF(p=>({...p,telefonos:[...(p.telefonos||[]),{nombre:"",numero:""}]}))}>+ Teléfono</button>
          </div>
          <div style={fg}><label style={lbl}>🌎 En caso de sismo</label>{txtArea("sismo",110)}</div>
          <div style={fg}><label style={lbl}>🔥 En caso de incendio</label>{txtArea("incendio",110)}</div>
          <div style={fg}><label style={lbl}>ℹ️ Otras indicaciones (tsunami, corte de luz, fuga de gas…)</label>{txtArea("otros",70)}</div>
          <div style={fg}><label style={lbl}>🗺️ Plano de evacuación (imagen)</label>
            <input ref={fileRef} type="file" accept="image/*" style={{display:"none"}} onChange={subirPlano}/>
            <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap"}}>
              <button style={BS(true)} onClick={()=>fileRef.current.click()}>{f.planoUrl?"Cambiar plano":"Subir plano"}</button>
              {f.planoUrl&&<button style={BG(true)} onClick={()=>setF(p=>({...p,planoUrl:""}))}>Quitar</button>}
              <span style={{fontSize:11,color:"#667085"}}>Si el plano está en PDF, guárdalo como imagen (captura) antes de subirlo.</span>
            </div>
            {f.planoUrl&&<img src={f.planoUrl} alt="Plano" style={{maxWidth:"100%",maxHeight:260,marginTop:8,borderRadius:8,border:"1px solid #E4E7EC"}}/>}
          </div>
          <div style={fg}><label style={lbl}>Revisado por (prevencionista / comité)</label><input style={inp} value={f.revisadoPor||""} onChange={ev=>{const v=ev.target.value;setF(p=>({...p,revisadoPor:v}));}} placeholder="Ej: Ing. en prevención Juan Pérez · Comité 2026"/></div>
          <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
            <button style={BS(true)} onClick={()=>setEdit(false)} disabled={guardando}>Cancelar</button>
            <button style={{...BP(true),opacity:guardando?.7:1}} onClick={guardarPlan} disabled={guardando}>{guardando?"Guardando...":"Publicar plan"}</button>
          </div>
        </div>
      )}

      {tab==="sim"&&(
        <div>
          {esAdm&&!nsim&&<div style={{marginBottom:10}}><button style={BP(true)} onClick={()=>setNsim({id:uid(),fecha:hoyISO(),tipo:"Sismo",torres:"Todas",participantes:"",tiempoMin:"",observaciones:"",informadoSEC:false})}>+ Registrar simulacro</button></div>}
          {nsim&&(
            <div style={card}>
              <div style={{display:"grid",gridTemplateColumns:mob?"1fr":"1fr 1fr",gap:10}}>
                <div><label style={lbl}>Fecha</label><input type="date" style={inp} value={nsim.fecha} onChange={ev=>setNsim(p=>({...p,fecha:ev.target.value}))}/></div>
                <div><label style={lbl}>Tipo</label><select style={sel} value={nsim.tipo} onChange={ev=>setNsim(p=>({...p,tipo:ev.target.value}))}>{SIM_TIPOS.map(t=><option key={t}>{t}</option>)}</select></div>
                <div><label style={lbl}>Torres</label><select style={sel} value={nsim.torres} onChange={ev=>setNsim(p=>({...p,torres:ev.target.value}))}><option>Todas</option>{(towers||[]).filter(t=>t.active&&t.name!=="Comun").map(t=><option key={t.id} value={t.name}>{t.label}</option>)}</select></div>
                <div><label style={lbl}>Participantes (aprox.)</label><input type="number" min="0" style={inp} value={nsim.participantes} onChange={ev=>setNsim(p=>({...p,participantes:ev.target.value}))}/></div>
                <div><label style={lbl}>Tiempo de evacuación (minutos)</label><input type="number" min="0" step="0.5" style={inp} value={nsim.tiempoMin} onChange={ev=>setNsim(p=>({...p,tiempoMin:ev.target.value}))}/></div>
                <label style={{display:"flex",gap:8,alignItems:"center",fontSize:12,marginTop:18}}><input type="checkbox" checked={!!nsim.informadoSEC} onChange={ev=>setNsim(p=>({...p,informadoSEC:ev.target.checked}))}/>Informado a la Secretaría Ejecutiva de Condominios</label>
                <div style={{gridColumn:"1/-1"}}><label style={lbl}>Observaciones y mejoras</label><textarea style={{...inp,height:70,fontFamily:"inherit"}} value={nsim.observaciones} onChange={ev=>setNsim(p=>({...p,observaciones:ev.target.value}))} placeholder="Qué funcionó, qué falló, qué hay que corregir…"/></div>
              </div>
              <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:10}}>
                <button style={BS(true)} onClick={()=>setNsim(null)}>Cancelar</button>
                <button style={BP(true)} onClick={async()=>{if(!nsim.fecha){showToast("Indica la fecha","error");return;}const list=[...sims.filter(x=>x.id!==nsim.id),nsim];if(await guardarSims(list)){setNsim(null);showToast("Simulacro registrado");}}}>Guardar</button>
              </div>
            </div>
          )}
          {sims.length===0?<div style={card}><Empty msg="No hay simulacros registrados. La ley exige al menos uno al año."/></div>:[...sims].sort((a,b)=>new Date(b.fecha)-new Date(a.fecha)).map(x=>(
            <div key={x.id} style={{...card,padding:12,marginBottom:8}}>
              <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
                <div><div style={{fontWeight:700,fontSize:13}}>{x.tipo} · {fmtD(x.fecha)}</div><div style={{fontSize:12,color:"#475467"}}>Torres: {x.torres||"Todas"}{x.participantes?" · "+x.participantes+" participantes":""}{x.tiempoMin?" · evacuación en "+x.tiempoMin+" min":""}</div>{x.observaciones&&<div style={{fontSize:12,color:"#344054",marginTop:4,whiteSpace:"pre-wrap"}}>{x.observaciones}</div>}</div>
                <div style={{display:"flex",flexDirection:"column",gap:4,alignItems:"flex-end"}}>
                  <span style={x.informadoSEC?bdg("#16a34a","#f0fdf4"):bdg("#d97706","#fffbeb")}>{x.informadoSEC?"✓ Informado":"Falta informar"}</span>
                  {esAdm&&<div style={{display:"flex",gap:4}}><button style={BS(true)} onClick={()=>setNsim(x)}>Editar</button><button style={BD(true)} onClick={async()=>{if(await confirmar("¿Eliminar este simulacro?"))await guardarSims(sims.filter(y=>y.id!==x.id));}}>🗑</button></div>}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab==="brig"&&(
        <div>
          <div style={{...alrt("warning"),fontSize:12}}>Datos personales: solo los ve el personal del edificio. No se muestran a los residentes.</div>
          {esAdm&&!nbrig&&<div style={{marginBottom:10}}><button style={BP(true)} onClick={()=>setNbrig({id:uid(),nombre:"",torre:"",funcion:BRIG_FUNC[1],telefono:""})}>+ Agregar brigadista</button></div>}
          {nbrig&&(
            <div style={card}>
              <div style={{display:"grid",gridTemplateColumns:mob?"1fr":"1fr 1fr",gap:10}}>
                <div><label style={lbl}>Nombre</label><input style={inp} value={nbrig.nombre} onChange={ev=>setNbrig(p=>({...p,nombre:ev.target.value}))}/></div>
                <div><label style={lbl}>Torre</label><select style={sel} value={nbrig.torre} onChange={ev=>setNbrig(p=>({...p,torre:ev.target.value}))}><option value="">Todas / general</option>{(towers||[]).filter(t=>t.active&&t.name!=="Comun").map(t=><option key={t.id} value={t.name}>{t.label}</option>)}</select></div>
                <div><label style={lbl}>Función</label><select style={sel} value={nbrig.funcion} onChange={ev=>setNbrig(p=>({...p,funcion:ev.target.value}))}>{BRIG_FUNC.map(t=><option key={t}>{t}</option>)}</select></div>
                <div><label style={lbl}>Teléfono</label><input type="tel" style={inp} value={nbrig.telefono} onChange={ev=>setNbrig(p=>({...p,telefono:ev.target.value}))}/></div>
              </div>
              <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:10}}>
                <button style={BS(true)} onClick={()=>setNbrig(null)}>Cancelar</button>
                <button style={BP(true)} onClick={async()=>{if(!nbrig.nombre.trim()){showToast("Escribe el nombre","error");return;}const list=[...brig.filter(x=>x.id!==nbrig.id),{...nbrig,nombre:nbrig.nombre.trim()}];if(await guardarBrig(list)){setNbrig(null);showToast("Brigadista guardado");}}}>Guardar</button>
              </div>
            </div>
          )}
          {brig.length===0?<div style={card}><Empty msg="No hay brigadistas registrados."/></div>:(
            <div style={card}>{[...brig].sort((a,b)=>(a.torre||"").localeCompare(b.torre||"")||a.funcion.localeCompare(b.funcion)).map(x=>(
              <div key={x.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,padding:"8px 0",borderBottom:"1px solid #F2F4F7",flexWrap:"wrap"}}>
                <div><div style={{fontWeight:600,fontSize:13}}>{x.nombre}</div><div style={{fontSize:11,color:"#475467"}}>{x.funcion}{x.torre?" · Torre "+x.torre:" · General"}</div></div>
                <div style={{display:"flex",gap:6,alignItems:"center"}}>
                  {x.telefono&&<a href={"tel:"+x.telefono} style={{fontSize:12,color:"#3b82f6",textDecoration:"none"}}>📞 {x.telefono}</a>}
                  {esAdm&&<><button style={BS(true)} onClick={()=>setNbrig(x)}>Editar</button><button style={BD(true)} onClick={async()=>{if(await confirmar("¿Quitar a "+x.nombre+"?"))await guardarBrig(brig.filter(y=>y.id!==x.id));}}>🗑</button></>}
                </div>
              </div>
            ))}</div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Dashboard ──────────────────────────────────────────────────────────────
function Dashboard({reqs,tasks,mant,role,onOpen,onNew,setReqs,showToast,mob,deleteTask,deleteReq,goList,addEmail,session}){
  const abiertas=reqs.filter(esAbierta).sort(ordPrioridad);
  const emerg=abiertas.filter(r=>r.priority==="Emergencia");
  const sinAsignar=abiertas.filter(r=>!r.assignedTo||r.assignedTo==="Sin asignar");
  const recent=[...reqs].sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt)).slice(0,5);
  const byCat=Object.keys(DEF_CATS).map(c=>({c,n:reqs.filter(r=>r.category===c).length})).filter(x=>x.n>0).sort((a,b)=>b.n-a.n).slice(0,6);
  const mv=mant.filter(m=>getMantStatus(m)==="Vencida").length;
  const mp=mant.filter(m=>getMantStatus(m)==="Por vencer").length;
  const isAnalyst=role==="Administrador"||role==="Administrador Edificio"||role==="Comite";
  const puedeCerrar=can(role,"closeCases")&&!!setReqs;
  const [closingId,setClosingId]=useState(null);
  const [closeNote,setCloseNote]=useState("");
  const [verTodas,setVerTodas]=useState(false);
  const [verVenc,setVerVenc]=useState(false);

  const quickClose=(r)=>{
    if(!closeNote.trim()){showToast("Escribe una nota de cierre","error");return;}
    const upd=cerrarReq(r,closeNote.trim(),session?.nombre||role);
    setReqs(p=>p.map(x=>x.id===r.id?upd:x));
    if(tieneCorreo(upd)&&addEmail) addEmail(mailCierre(upd,closeNote.trim()));
    showToast("Solicitud "+r.code+" cerrada"+(tieneCorreo(upd)?" · se avisó al residente":""));
    setClosingId(null); setCloseNote("");
  };

  const nFuera=abiertas.filter(fueraPlazo).length;
  // Cerradas que el residente marcó como NO resueltas
  const noResueltas=reqs.filter(r=>r.status==="Cerrada"&&evalDe(r)&&evalDe(r).resuelto===false);
  const reabrir=r=>{ setReqs(p=>p.map(x=>x.id===r.id?reabrirReq(r,session?.nombre||role,"El residente indicó que no quedó resuelto"):x)); showToast("Solicitud "+r.code+" reabierta"); };
  const tareasVencidas=tasks.filter(t=>tareaPend(t)&&diffDue(t)<0).sort((a,b)=>new Date(a.dueDate)-new Date(b.dueDate));
  const tareasPorVencer=tasks.filter(t=>tareaPend(t)&&diffDue(t)>=0&&diffDue(t)<=3).sort((a,b)=>new Date(a.dueDate)-new Date(b.dueDate));
  const listaVenc=verVenc?tareasVencidas:tareasVencidas.slice(0,5);
  const listaAb=verTodas?abiertas:abiertas.slice(0,8);

  const filaOrden=(t,borde,badge)=>{
    const req=reqs.find(r=>r.id===t.requestId);
    return(
      <div key={t.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",padding:"6px 0",borderBottom:"1px solid "+borde,flexWrap:"wrap",gap:8}}>
        <div style={{cursor:req?"pointer":"default",minWidth:0,flex:1}} onClick={()=>req&&onOpen(req)} title={req?"Abrir solicitud "+req.code:""}>
          <div style={{fontSize:12,fontWeight:600}}>{t.title}</div>
          <div style={{fontSize:11,color:"#475467"}}>{req?<span style={{color:"#3b82f6",fontWeight:600}}>{req.code}</span>:"—"} · 👤 {t.responsible||"Sin responsable"} · 📅 {fmtD(t.dueDate)}</div>
        </div>
        <div style={{display:"flex",gap:6,alignItems:"center"}}>
          {badge}
          {can(role,"manageConfig")&&deleteTask&&<button style={BD(true)} onClick={async ()=>{if(await confirmar("¿Eliminar orden?"))deleteTask(t.id);}}>🗑</button>}
        </div>
      </div>
    );
  };

  return(
    <div>
      {emerg.map(em=>(
        <div key={em.id} style={{...card,background:"#fef2f2",border:"1px solid #fca5a5",cursor:"pointer",display:"flex",alignItems:"center",gap:10}} onClick={()=>onOpen(em)}>
          <span style={{fontWeight:700,color:"#D92D20"}}>⚠</span>
          <div style={{flex:1}}><strong style={{color:"#D92D20"}}>EMERGENCIA: {em.code}</strong><div style={{fontSize:12,color:"#ef4444"}}>{em.category} · abierta hace {diasAbierta(em)} día(s)</div></div>
        </div>
      ))}
      {(mv>0||mp>0)&&<div style={{...card,background:"#fffbeb",border:"1px solid #fde68a",display:"flex",alignItems:"center",gap:10}}><span style={{fontWeight:700,color:"#92400e"}}>!</span><strong style={{color:"#92400e"}}>Mantenciones: {mv>0?mv+" vencida(s)":""}{mv>0&&mp>0?" / ":""}{mp>0?mp+" por vencer":""}</strong></div>}

      {/* KPIs unificados */}
      <Grid cols={4} mob={mob}>
        <Kpi value={abiertas.length} label="Solicitudes abiertas" color="#3b82f6" mob={mob} onClick={goList&&(()=>goList("abiertas"))}/>
        <Kpi value={emerg.length} label="Emergencias activas" color="#ef4444" mob={mob} onClick={goList&&(()=>goList("emergencias"))}/>
        <Kpi value={sinAsignar.length} label="Sin asignar" color="#f59e0b" mob={mob} onClick={goList&&(()=>goList("sinasignar"))}/>
        <Kpi value={nFuera} label="Fuera de plazo" color="#f97316" mob={mob} onClick={goList&&(()=>goList("fueraplazo"))}/>
      </Grid>

      {/* Ley 21.442 art. 18: solicitudes por responder con plazo próximo o vencido */}
      {isAnalyst&&(()=>{
        const urg=reqs.filter(r=>porResponder(r)&&diasLegal(r)!==null&&diasLegal(r)<=5).sort((a,b)=>diasLegal(a)-diasLegal(b));
        if(!urg.length) return null;
        const venc=urg.filter(r=>diasLegal(r)<0).length;
        return(
          <div style={{...card,background:venc?"#fef2f2":"#fffbeb",border:"1px solid "+(venc?"#fca5a5":"#fde68a"),marginBottom:12}}>
            <div style={{fontWeight:700,color:venc?"#D92D20":"#92400e",fontSize:13,marginBottom:2}}>⚖️ Solicitudes por responder — plazo legal de 20 días ({urg.length})</div>
            <div style={{fontSize:11,color:"#475467",marginBottom:8}}>Ley 21.442, art. 18. Se dan por respondidas al asignarlas, ponerlas en proceso, cerrarlas o rechazarlas.</div>
            {urg.slice(0,8).map(r=>(
              <div key={r.id} onClick={()=>onOpen(r)} style={{display:"flex",justifyContent:"space-between",gap:8,padding:"6px 0",borderBottom:"1px solid "+(venc?"#fecaca":"#fde68a"),cursor:"pointer",flexWrap:"wrap"}}>
                <div style={{minWidth:0,flex:1}}><span style={{fontWeight:600,color:"#3b82f6",fontSize:12}}>{r.code}</span><span style={{fontSize:11,color:"#475467",marginLeft:6}}>{r.category} · {r.requesterName}</span></div>
                <span style={{fontSize:11,fontWeight:700,color:legalColor(r)}}>{legalTxt(r)}</span>
              </div>
            ))}
            {urg.length>8&&goList&&<button style={{...BS(true),marginTop:8,fontSize:11}} onClick={()=>goList("porresponder")}>Ver todas</button>}
          </div>
        );
      })()}

      {/* El residente dice que no quedó resuelto */}
      {isAnalyst&&noResueltas.length>0&&(
        <div style={{...card,background:"#fff7ed",border:"1px solid #fdba74",marginBottom:12}}>
          <div style={{fontWeight:700,color:"#c2410c",fontSize:13,marginBottom:8}}>👎 El residente indicó que NO quedó resuelto ({noResueltas.length})</div>
          {noResueltas.map(r=>(
            <div key={r.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,padding:"6px 0",borderBottom:"1px solid #fed7aa",flexWrap:"wrap"}}>
              <div style={{cursor:"pointer",minWidth:0,flex:1}} onClick={()=>onOpen(r)}>
                <span style={{fontWeight:600,color:"#3b82f6",fontSize:12}}>{r.code}</span><span style={{fontSize:11,color:"#475467",marginLeft:6}}>{r.category} · {r.requesterName}</span>
                {r.closeNote&&<div style={{fontSize:11,color:"#667085"}}>Cierre: {r.closeNote}</div>}
              </div>
              {puedeCerrar&&<button style={BW(true)} onClick={()=>reabrir(r)}>↺ Reabrir</button>}
            </div>
          ))}
        </div>
      )}

      {/* Órdenes vencidas sin informe */}
      {tareasVencidas.length>0&&(
        <div style={{...card,background:"#fef2f2",border:"1px solid #fca5a5",marginBottom:12}}>
          <div style={{fontWeight:700,color:"#D92D20",fontSize:13,marginBottom:8}}>⚠ Órdenes vencidas sin informe ({tareasVencidas.length})</div>
          {listaVenc.map(t=>filaOrden(t,"#fca5a5",<span style={bdg("#ef4444","#fff")}>{Math.abs(diffDue(t))} día(s) vencida</span>))}
          {tareasVencidas.length>5&&<button style={{...BS(true),marginTop:8,fontSize:11}} onClick={()=>setVerVenc(v=>!v)}>{verVenc?"Ver menos":"Ver las "+tareasVencidas.length}</button>}
        </div>
      )}

      {/* Órdenes por vencer */}
      {tareasPorVencer.length>0&&(
        <div style={{...card,background:"#fffbeb",border:"1px solid #fde68a",marginBottom:12}}>
          <div style={{fontWeight:700,color:"#92400e",fontSize:13,marginBottom:8}}>⏰ Órdenes por vencer en 3 días ({tareasPorVencer.length})</div>
          {tareasPorVencer.map(t=>filaOrden(t,"#fde68a",<span style={bdg("#92400e","#fff")}>{diffDue(t)===0?"Vence hoy":diffDue(t)+" día(s)"}</span>))}
        </div>
      )}

      {/* Solicitudes abiertas: lo que hay que resolver, ordenado por prioridad y antigüedad */}
      {isAnalyst&&(
        <div style={card}>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:4}}>
            <div style={{fontWeight:700,fontSize:13}}>📋 Solicitudes abiertas ({abiertas.length})</div>
            {can(role,"create")&&<button style={BP(true)} onClick={onNew}>+ Nueva</button>}
          </div>
          <div style={{fontSize:11,color:"#667085",marginBottom:8}}>Ordenadas por prioridad y antigüedad. Los gráficos y tendencias están en Reportes.</div>
          {abiertas.length===0?<Empty msg="No hay solicitudes abiertas 🎉"/>:listaAb.map(r=>{
            const da=diasAbierta(r);
            const sinAs=!r.assignedTo||r.assignedTo==="Sin asignar";
            return(
              <div key={r.id} style={{padding:"8px 0",borderBottom:"1px solid #F2F4F7"}}>
                <div style={{display:"flex",justifyContent:"space-between",gap:8,cursor:"pointer"}} onClick={()=>onOpen(r)}>
                  <div style={{minWidth:0}}>
                    <span style={{fontWeight:600,color:"#3b82f6",fontSize:12}}>{r.code}</span>
                    <span style={{fontSize:11,color:"#475467",marginLeft:6}}>{r.category}</span>
                    <div style={{fontSize:11,color:sinAs?"#d97706":"#667085",fontWeight:sinAs?600:400}}>👤 {sinAs?"Sin asignar":r.assignedTo} · <span style={{color:da>30?"#ef4444":da>7?"#d97706":"#667085",fontWeight:da>7?600:400}}>{da===0?"hoy":"hace "+da+" día"+(da===1?"":"s")}</span>{fueraPlazo(r)&&<span style={{...bdg("#c2410c","#fff7ed"),marginLeft:6}}>Fuera de plazo ({slaTxt(r.priority)})</span>}</div>
                  </div>
                  <div style={{display:"flex",flexDirection:"column",gap:3,alignItems:"flex-end",flexShrink:0}}>
                    <PBadge p={r.priority}/><SBadge s={r.status}/>
                  </div>
                </div>
                {puedeCerrar&&(
                  closingId===r.id?(
                    <div style={{marginTop:6,display:"flex",gap:6}}>
                      <input style={{...inp,flex:1,fontSize:12,padding:"5px 8px"}} placeholder="Nota de cierre (obligatoria)..." value={closeNote} onChange={ev=>setCloseNote(ev.target.value)} onKeyDown={ev=>{if(ev.key==="Enter")quickClose(r);if(ev.key==="Escape"){setClosingId(null);setCloseNote("");}}} autoFocus/>
                      <button style={BP(true)} onClick={()=>quickClose(r)}>✓ Cerrar</button>
                      <button style={BS(true)} onClick={()=>{setClosingId(null);setCloseNote("");}}>✕</button>
                    </div>
                  ):(
                    <button style={{...BS(true),marginTop:4,fontSize:11}} onClick={()=>{setClosingId(r.id);setCloseNote("");}}>✓ Cerrar</button>
                  )
                )}
              </div>
            );
          })}
          {abiertas.length>8&&<button style={{...BS(true),marginTop:10,fontSize:11}} onClick={()=>setVerTodas(v=>!v)}>{verTodas?"Ver menos":"Ver las "+abiertas.length}</button>}
        </div>
      )}

      {/* Dashboard básico para otros roles */}
      {!isAnalyst&&(
        <div style={{display:"grid",gridTemplateColumns:mob?"1fr":"2fr 1fr",gap:14}}>
          <div style={card}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
              <div style={{fontWeight:600,fontSize:13}}>Solicitudes recientes</div>
              {can(role,"create")&&<button style={BP(true)} onClick={onNew}>+ Nueva</button>}
            </div>
            {recent.length===0?<Empty msg="Sin solicitudes"/>:recent.map(r=>(
              <div key={r.id} style={{padding:"8px 0",borderBottom:"1px solid #F2F4F7",cursor:"pointer",display:"flex",justifyContent:"space-between"}} onClick={()=>onOpen(r)}>
                <div><span style={{fontWeight:600,color:"#3b82f6",fontSize:12}}>{r.code}</span><div style={{fontSize:11,color:"#475467"}}>{r.category}</div></div>
                <div style={{display:"flex",flexDirection:"column",gap:3,alignItems:"flex-end"}}><PBadge p={r.priority}/><SBadge s={r.status}/></div>
              </div>
            ))}
          </div>
          <div style={card}>
            <div style={{fontWeight:600,fontSize:13,marginBottom:8}}>Por categoria</div>
            {byCat.length===0?<Empty msg="Sin datos"/>:byCat.map(x=>(
              <div key={x.c} style={{marginBottom:8}}>
                <div style={{display:"flex",justifyContent:"space-between",fontSize:11,marginBottom:2}}><span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",maxWidth:120}}>{x.c}</span><span style={{fontWeight:600}}>{x.n}</span></div>
                <div style={{height:5,background:"#F2F4F7",borderRadius:99}}><div style={{height:5,background:"#3b82f6",borderRadius:99,width:(x.n/Math.max(reqs.length,1)*100)+"%"}}/></div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── ReqList ────────────────────────────────────────────────────────────────
function ReqList({reqs,role,onOpen,setReqs,deleteReq,showToast,addEmail,mob,towers,respList,session,tab,setTab}){
  const FI0={status:"",priority:"",tower:"",responsible:"",proveedor:"",q:""};
  const [fi,setFi]=useState(FI0);
  const [sort,setSort]=useState("date");
  const [tabLocal,setTabLocal]=useState("abiertas");
  const tabAct=tab||tabLocal;
  const cambiarTab=t=>{(setTab||setTabLocal)(t);};
  const actTowers=(towers||[]).filter(t=>t.active).map(t=>t.name);
  const base=role==="Residente"?reqs.filter(r=>r.requesterEmail===session?.email):reqs;
  const sinAsig=r=>!r.assignedTo||r.assignedTo==="Sin asignar";
  // Pestañas rápidas: lo normal es trabajar sobre lo que sigue abierto
  const TABS=[
    {id:"abiertas",label:"Abiertas",f:esAbierta},
    {id:"sinasignar",label:"Sin asignar",f:r=>esAbierta(r)&&sinAsig(r)},
    {id:"emergencias",label:"Emergencias",f:r=>esAbierta(r)&&r.priority==="Emergencia"},
    {id:"porresponder",label:"Por responder",f:porResponder},
    {id:"fueraplazo",label:"Fuera de plazo",f:fueraPlazo},
    {id:"cerradas",label:"Cerradas",f:r=>!esAbierta(r)},
    {id:"todas",label:"Todas",f:()=>true},
  ];
  const tabDef=TABS.find(t=>t.id===tabAct)||TABS[0];

  // Listas únicas para filtros
  const respOptions=[...new Set(base.map(r=>r.assignedTo).filter(x=>x&&x!=="Sin asignar"))].sort();
  const provOptions=[...new Set(base.map(r=>r.proveedor).filter(Boolean))].sort();
  const hayFiltros=Object.values(fi).some(Boolean);
  const q=fi.q.trim().toLowerCase();

  const visible=base.filter(r=>{
    if(!tabDef.f(r)) return false;
    if(fi.status&&r.status!==fi.status) return false;
    if(fi.priority&&r.priority!==fi.priority) return false;
    if(fi.tower&&r.tower!==fi.tower) return false;
    if(fi.responsible&&r.assignedTo!==fi.responsible) return false;
    if(fi.proveedor&&r.proveedor!==fi.proveedor) return false;
    if(q&&![r.code,r.requesterName,r.category,r.subcategory,r.description,r.unit,r.assignedTo,r.proveedor].filter(Boolean).join(" ").toLowerCase().includes(q)) return false;
    return true;
  }).sort((a,b)=>sort==="priority"?ordPrioridad(a,b):new Date(b.createdAt)-new Date(a.createdAt));

  const antig=r=>{const d=diasAbierta(r);return d===0?"hoy":"hace "+d+" día"+(d===1?"":"s");};
  const corta=(t,n)=>!t?"":t.length>n?t.slice(0,n)+"…":t;

  return(
    <div>
      <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:10}}>
        {TABS.map(t=>{
          const n=base.filter(t.f).length, on=tabAct===t.id;
          const rojo=(t.id==="emergencias"&&n>0)||(t.id==="porresponder"&&base.some(r=>porResponder(r)&&diasLegal(r)<0)), amar=(t.id==="sinasignar"||t.id==="fueraplazo"||t.id==="porresponder")&&n>0;
          const col=rojo?"#D92D20":amar?"#d97706":"#3b82f6";
          return <button key={t.id} onClick={()=>cambiarTab(t.id)} style={{padding:mob?"8px 12px":"6px 12px",borderRadius:99,fontSize:12,cursor:"pointer",border:"1px solid "+(on?col:"#E4E7EC"),background:on?col:"#fff",color:on?"#fff":(rojo||amar?col:"#475467"),fontWeight:on||rojo||amar?600:400}}>{t.label} <span style={{opacity:.85}}>({n})</span></button>;
        })}
      </div>
      <div style={{...card,padding:12,marginBottom:12}}>
        <div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:8}}>
          <input style={{...inp,flex:"2 1 180px",minWidth:140}} placeholder="🔍 Buscar por código, nombre, depto o descripción..." value={fi.q} onChange={ev=>setFi(p=>({...p,q:ev.target.value}))}/>
          {[["status","Estado",STATUSES],["priority","Prioridad",PRIORITIES],["tower","Torre",actTowers]].map(([k,l,opts])=>(
            <select key={k} style={{...sel,flex:"1 1 110px",color:fi[k]?"#101828":"#667085"}} value={fi[k]} onChange={ev=>{const v=ev.target.value;setFi(p=>({...p,[k]:v}));if(k==="status"&&v)cambiarTab("todas");}}>
              <option value="">{l}: todos</option>
              {opts.map(o=><option key={o}>{o}</option>)}
            </select>
          ))}
          <select style={{...sel,flex:"1 1 110px",color:fi.responsible?"#101828":"#667085"}} value={fi.responsible} onChange={ev=>setFi(p=>({...p,responsible:ev.target.value}))}>
            <option value="">Responsable: todos</option>
            {respOptions.map(o=><option key={o}>{o}</option>)}
          </select>
          {provOptions.length>0&&(
            <select style={{...sel,flex:"1 1 110px",color:fi.proveedor?"#101828":"#667085"}} value={fi.proveedor} onChange={ev=>setFi(p=>({...p,proveedor:ev.target.value}))}>
              <option value="">Proveedor: todos</option>
              {provOptions.map(o=><option key={o}>{o}</option>)}
            </select>
          )}
        </div>
        <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
          <span style={{fontSize:11,color:"#667085"}}>Ordenar:</span>
          <button style={sort==="date"?BP(true):BS(true)} onClick={()=>setSort("date")}>Más recientes</button>
          <button style={sort==="priority"?BP(true):BS(true)} onClick={()=>setSort("priority")}>Más urgentes</button>
          {hayFiltros&&<button style={BG(true)} onClick={()=>setFi(FI0)}>✕ Limpiar filtros</button>}
          <span style={{marginLeft:"auto",fontSize:11,color:"#475467"}}>{visible.length} solicitud{visible.length===1?"":"es"}</span>
        </div>
      </div>
      {visible.length===0?(
        <div style={{...card,textAlign:"center",padding:"32px 16px"}}>
          <div style={{fontSize:13,color:"#475467",marginBottom:hayFiltros?10:0}}>{hayFiltros?"Ninguna solicitud coincide con la búsqueda o los filtros.":tabAct==="abiertas"?"No hay solicitudes abiertas 🎉":tabAct==="sinasignar"?"Todas las solicitudes abiertas tienen responsable ✓":tabAct==="emergencias"?"No hay emergencias activas ✓":tabAct==="porresponder"?"Todas las solicitudes tienen respuesta ✓":tabAct==="fueraplazo"?"Ninguna solicitud abierta está fuera de plazo ✓":"Sin solicitudes"}</div>
          {hayFiltros&&<button style={BS(true)} onClick={()=>setFi(FI0)}>Limpiar filtros</button>}
        </div>
      ):mob?(
        <div>{visible.map(r=>(
          <div key={r.id} style={{...card,padding:12,marginBottom:8,cursor:"pointer",borderLeft:"4px solid "+(PC[r.priority]||"#E4E7EC")}} onClick={()=>onOpen(r)}>
            <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
              <div style={{minWidth:0}}>
                <span style={{fontWeight:700,color:"#3b82f6",fontSize:13}}>{r.code}</span><span style={{fontSize:11,color:"#475467",marginLeft:6}}>{r.category}</span>
                {r.description&&<div style={{fontSize:12,color:"#344054",marginTop:2}}>{corta(r.description,70)}</div>}
                <div style={{fontSize:11,color:"#667085",marginTop:3}}>{r.requesterName||"—"}{r.unit?" · "+(r.tower&&r.tower!=="Comun"?r.tower+"/":"")+r.unit:""} · {antig(r)}</div>
                <div style={{fontSize:11,color:sinAsig(r)&&esAbierta(r)?"#d97706":"#667085",fontWeight:sinAsig(r)&&esAbierta(r)?600:400}}>👤 {sinAsig(r)?"Sin asignar":r.assignedTo}</div>
              </div>
              <div style={{display:"flex",flexDirection:"column",gap:4,alignItems:"flex-end",flexShrink:0}}><PBadge p={r.priority}/><SBadge s={r.status}/>{fueraPlazo(r)&&<span style={bdg("#c2410c","#fff7ed")}>Fuera de plazo</span>}{porResponder(r)&&diasLegal(r)!==null&&diasLegal(r)<=5&&<span style={bdg(legalColor(r),"#fff")}>⚖️ {legalTxt(r)}</span>}{(r.status==="Cerrada"&&evalDe(r))&&<span style={bdg(evalDe(r).resuelto?"#16a34a":"#c2410c",evalDe(r).resuelto?"#f0fdf4":"#fff7ed")}>{evalDe(r).resuelto?"👍":"👎 No resuelta"}</span>}</div>
            </div>
          </div>
        ))}</div>
      ):(
        <div style={{...card,overflowX:"auto"}}>
          <table style={tbl}>
            <thead><tr>{["","Código","Solicitante","Solicitud","Ubicación","Prioridad","Estado","Responsable","Proveedor","Ingreso",""].map((h,i)=><th key={i} style={thS}>{h}</th>)}</tr></thead>
            <tbody>{visible.map(r=>(
              <tr key={r.id} style={{background:r.priority==="Emergencia"&&esAbierta(r)?"#fef2f2":"",cursor:"pointer"}} onClick={()=>onOpen(r)} title="Abrir solicitud">
                <td style={tdS}>{r.priority==="Emergencia"?"⚠":""}</td>
                <td style={tdS}><span style={{fontWeight:600,color:"#3b82f6"}}>{r.code}</span></td>
                <td style={tdS}><div>{r.requesterName}</div><div style={{fontSize:12,color:"#667085"}}>{r.requesterEmail}</div></td>
                <td style={{...tdS,maxWidth:240}}><div>{r.category}</div>{r.description&&<div style={{fontSize:12,color:"#667085",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}} title={r.description}>{corta(r.description,60)}</div>}</td>
                <td style={tdS}>{r.tower}{r.unit?"/"+r.unit:""}</td>
                <td style={tdS}><PBadge p={r.priority}/></td>
                <td style={tdS}><SBadge s={r.status}/></td>
                <td style={{...tdS,color:sinAsig(r)&&esAbierta(r)?"#d97706":undefined,fontWeight:sinAsig(r)&&esAbierta(r)?600:400}}>{r.assignedTo}</td>
                <td style={tdS}>{r.proveedor||"—"}</td>
                <td style={tdS}><div style={{fontSize:11,color:"#475467"}}>{fmtD(r.createdAt)}</div>{esAbierta(r)&&<div style={{fontSize:12,color:diasAbierta(r)>30?"#ef4444":diasAbierta(r)>7?"#d97706":"#667085"}}>{antig(r)}</div>}{fueraPlazo(r)&&<div style={{fontSize:12,color:"#c2410c",fontWeight:600}}>Fuera de plazo</div>}{porResponder(r)&&diasLegal(r)!==null&&diasLegal(r)<=5&&<div style={{fontSize:12,color:legalColor(r),fontWeight:700}}>⚖️ {legalTxt(r)}</div>}{(r.status==="Cerrada"&&evalDe(r))&&<div style={{fontSize:12,color:evalDe(r).resuelto?"#16a34a":"#c2410c",fontWeight:600}}>{evalDe(r).resuelto?"👍 Confirmada":"👎 No resuelta"}</div>}</td>
                <td style={tdS} onClick={ev=>ev.stopPropagation()}>
                  <div style={{display:"flex",gap:4}}>
                    {can(role,"manageConfig")&&(
                      <button style={BD(true)} title="Eliminar solicitud" onClick={async ev=>{ev.stopPropagation();if(await confirmar("¿Eliminar "+r.code+"? Esta acción no se puede deshacer."))deleteReq(r.id);}}>🗑</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── ReqDetail ──────────────────────────────────────────────────────────────
function ReqDetail({req,reqs,tasks,atts,emails,role,setReqs,setTasks,deleteTask,setAtts,addEmail,showToast,onBack,setSelReq,mob,respList,respAssign,usuarios,session}){
  const r=reqs.find(x=>x.id===req.id)||req;
  const safeHistory=r.history||[];
  const safeComments=r.comments||[];
  const myTasks=tasks.filter(t=>t.requestId===r.id);
  const myEmails=emails.filter(em=>em.requestId===r.id);
  const [comment,setComment]=useState("");
  const [linkCtrl,setLinkCtrl]=useState(false);
  const [ns,setNs]=useState(r.status);
  const [asgn,setAsgn]=useState(r.assignedTo||"Sin asignar");
  const [showTF,setShowTF]=useState(false);
  const [ordenYComenzar,setOrdenYComenzar]=useState(false);
  const [showEv,setShowEv]=useState(null);
  const [showCl,setShowCl]=useState(false);
  const [tab,setTab]=useState("info");
  const [etapa,setEtapa]=useState(PASOS.includes(pasoDe(r.status))?pasoDe(r.status):"Ingresada");
  useEffect(()=>{ if(PASOS.includes(pasoDe(r.status))) setEtapa(pasoDe(r.status)); },[r.status,r.id]);
  const [rechazando,setRechazando]=useState(false);
  const [motivo,setMotivo]=useState("");

  const upd=(ch,he)=>{
    const updated={...r,...ch,history:he?[...safeHistory,{date:new Date().toISOString(),user:role,...he}]:safeHistory};
    setReqs(p=>p.map(x=>x.id===r.id?updated:x));
    setSelReq(prev=>({...prev,...ch}));
  };
  const applyStatus=()=>{
    if(ns===r.status) return;
    if(ns==="Cerrada"){ if(!can(role,"closeCases")){showToast("Solo la administración puede cerrar solicitudes","error");setNs(r.status);return;} setShowCl(true);return; }
    upd({status:ns},{action:"Estado cambiado",from:r.status,to:ns});
    addEmail({requestId:r.id,date:new Date().toISOString(),to:r.requesterEmail,subject:r.code+" Estado: "+ns,type:"Cambio de estado",status:"Enviado",body:"Cambio a: "+ns});
    showToast("Estado actualizado");
  };
  // Mueve la solicitud a otra etapa y avisa al residente
  const MSG_ETAPA={Ingresada:"fue recibida","En revision":"está en revisión",Asignada:"ya tiene un responsable","En proceso":"está en proceso: se está trabajando en la solución",Resuelta:"fue resuelta y está en revisión final",Rechazada:"fue rechazada"};
  const moverA=(dest,nota)=>{
    if(dest===r.status) return;
    if(dest==="Cerrada"){ if(!can(role,"closeCases")){showToast("Solo la administración puede cerrar solicitudes","error");return;} setShowCl(true); return; }
    if(!can(role,"changeStatus")){showToast("Sin permisos","error");return;}
    upd({status:dest},{action:dest==="Rechazada"?"Solicitud rechazada":"Etapa cambiada",from:r.status,to:dest,note:nota||""});
    setNs(dest);
    // Al residente solo se le avisa lo importante: cuando se empieza a trabajar y si se rechaza.
    // La asignación se avisa en applyAsgn y el cierre en mailCierre.
    const avisar=tieneCorreo(r)&&(dest==="En proceso"||dest==="Rechazada");
    if(avisar) addEmail({requestId:r.id,date:new Date().toISOString(),to:r.requesterEmail,subject:"[CondoAdmin] Solicitud "+r.code+": "+(PASO_LBL[dest]||dest),type:"Cambio de estado",status:"Enviado",body:"Hola "+(r.requesterName||"")+",\n\nTu solicitud "+r.code+(r.category?" ("+r.category+")":"")+" "+(MSG_ETAPA[dest]||"cambió a "+dest)+"."+(nota?"\n\nMotivo: "+nota:"")+"\n\n— CondoAdmin"});
    showToast(r.code+" → "+(PASO_LBL[dest]||dest)+(avisar?" · se avisó al residente":""));
    if(PASOS.includes(dest)) setEtapa(dest);
  };
  const rechazar=()=>{ if(!motivo.trim()){showToast("Escribe el motivo del rechazo","error");return;} moverA("Rechazada",motivo.trim()); setRechazando(false); setMotivo(""); };
  const applyAsgn=async()=>{
    if(!asgn||asgn==="Sin asignar"){showToast("Seleccione responsable","error");return;}
    // Si la solicitud ya va más adelante, solo cambia el responsable (no retrocede)
    const yaAvanzada=PASOS.indexOf(pasoDe(r.status))>PASOS.indexOf("Asignada");
    upd(yaAvanzada?{assignedTo:asgn}:{assignedTo:asgn,status:"Asignada"},{action:"Asignada a "+asgn,from:yaAvanzada?null:r.status,to:yaAvanzada?null:"Asignada"});
    showToast("Responsable asignado");
    // Primera asignación: se avisa al residente
    if(tieneCorreo(r)&&(!r.assignedTo||r.assignedTo==="Sin asignar")) addEmail({requestId:r.id,date:new Date().toISOString(),to:r.requesterEmail,subject:"[CondoAdmin] Solicitud "+r.code+": Asignada",type:"Cambio de estado",status:"Enviado",body:"Hola "+(r.requesterName||"")+",\n\nTu solicitud "+r.code+(r.category?" ("+r.category+")":"")+" ya tiene un responsable: "+asgn+".\n\n— CondoAdmin"});
    try{
      const _usSnap=await getDocs(query(collection(fbDb,"usuarios"),where("nombre","==",asgn),where("active","==",true)));
      const res={json:()=>_usSnap.docs.map(d=>d.data())};
      const users=await res.json(); const u=users&&users[0];
      if(u?.email) addEmail({requestId:r.id,date:new Date().toISOString(),to:u.email,subject:"[CondoAdmin] Solicitud "+r.code+" asignada",type:"Asignacion",status:"Enviado",body:"Hola "+u.nombre+", se te asignó: "+r.code});
    }catch(_){}
  };
  const addCmt=()=>{
    if(!comment.trim()) return;
    upd({comments:[...safeComments,{id:"c"+uid(),user:session?.nombre&&session.nombre!==role?session.nombre+" ("+role+")":role,date:new Date().toISOString(),text:comment.trim()}]});
    setComment(""); showToast("Comentario agregado");
  };
  const usuario=session?.nombre&&session.nombre!==role?session.nombre:role;
  // Proveedores = usuarios activos con rol Proveedor; los administradores también pueden ser proveedores
  const provs=[...new Map((usuarios||[]).filter(u=>u&&u.active!==false&&u.nombre&&["Proveedor","Administrador","Administrador Edificio"].includes(u.rol)).map(u=>[u.nombre,u])).values()].sort((a,b)=>a.nombre.localeCompare(b.nombre,"es"));
  const closeFinal=(nota,motivoSinOrden)=>{
    let c=cerrarReq(r,nota,usuario);
    if(motivoSinOrden){ c={...c,cierreSinOrden:motivoSinOrden}; c.history=c.history.map((h,i)=>i===c.history.length-1?{...h,note:"Sin orden de trabajo · "+motivoSinOrden+" · "+nota}:h); }
    setReqs(p=>p.map(x=>x.id===r.id?c:x)); setSelReq(c); setNs("Cerrada");
    if(tieneCorreo(c)) addEmail(mailCierre(c,nota));
    showToast("Solicitud cerrada"+(tieneCorreo(c)?" · se avisó al residente":"")); setShowCl(false); return true;
  };
  const reabrir=()=>{
    const c=reabrirReq(r,usuario,evalDe(r)&&evalDe(r).resuelto===false?"El residente indicó que no quedó resuelto":"");
    setReqs(p=>p.map(x=>x.id===r.id?c:x)); setSelReq(c); setNs(c.status); showToast("Solicitud reabierta");
  };
  const evaluar=async ok=>{
    if(usaServidor(session)){
      try{
        const res=await fetch(SITE_URL+"/api/evaluar",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({id:r.id,t:r.evalToken||"",r:ok?"si":"no"}).toString()});
        if(!res.ok) throw new Error();
        setSelReq(p=>({...p,evaluacion:{resuelto:ok,date:new Date().toISOString(),via:"app",token:r.evalToken||""}}));
        showToast(ok?"¡Gracias por confirmar!":"Gracias. Avisamos a la administración.");
      }catch(_){ showToast("No se pudo registrar tu respuesta. Intenta de nuevo.","error"); }
      return;
    }
    upd({evaluacion:{resuelto:ok,date:new Date().toISOString(),via:"app",token:r.evalToken||""}},{action:ok?"El residente confirmó que quedó resuelto":"El residente indicó que NO quedó resuelto",from:null,to:null});
    showToast(ok?"¡Gracias por confirmar!":"Gracias. Avisamos a la administración.");
  };

  const isProv=role==="Proveedor";
  const isEjecutor=isProv, nombre=session?.nombre||"", email=session?.email||"";
  // Personal que gestiona: trabaja la solicitud por etapas
  const staff=can(role,"changeStatus")||can(role,"assign");
  const selectorProveedor=(
              <div><label style={lbl}>Proveedor</label>
                <select style={{...sel,width:190}} value={r.proveedor||""} onChange={ev=>{
                  const val=ev.target.value||null;
                  if(val===(r.proveedor||null)) return;
                  upd({proveedor:val},{action:val?"Proveedor asignado: "+val:"Proveedor quitado",from:null,to:null});
                  const u=provs.find(x=>x.nombre===val);
                  if(u&&u.email&&u.email.includes("@")) addEmail({requestId:r.id,date:new Date().toISOString(),to:u.email,subject:"[CondoAdmin] Se te asignó la solicitud "+r.code,type:"Asignacion",status:"Enviado",body:"Hola "+u.nombre+",\n\nSe te asignó como proveedor la solicitud "+r.code+".\n\nUbicación: "+(r.tower||"")+(r.unit?" / "+r.unit:"")+"\nCategoría: "+(r.category||"")+(r.subcategory?" / "+r.subcategory:"")+"\nPrioridad: "+r.priority+"\n\n"+(r.description||"")+"\n\nIngresa al sistema para ver el detalle.\n\n— CondoAdmin"});
                  showToast(val?"Proveedor: "+val+(u&&u.email?" · se le avisó por correo":""):"Proveedor quitado");
                }}>
                  <option value="">Sin proveedor</option>
                  {[["Proveedores",provs.filter(u=>u.rol==="Proveedor")],["Administradores",provs.filter(u=>u.rol!=="Proveedor")]].map(([g,l])=>l.length>0&&<optgroup key={g} label={g}>{l.map(u=><option key={u.nombre} value={u.nombre}>{u.nombre}</option>)}</optgroup>)}
                  {r.proveedor&&!provs.some(u=>u.nombre===r.proveedor)&&<option value={r.proveedor}>{r.proveedor} (no registrado)</option>}
                </select>
                {provs.length===0&&<div style={{fontSize:12,color:"#667085",marginTop:2}}>Crea proveedores en Configuración → Usuarios</div>}
              </div>
  );
  const tarjetaCierre=(
        <div style={{...card,display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",background:evalDe(r)?(evalDe(r).resuelto?"#f0fdf4":"#fff7ed"):"#fff",borderColor:evalDe(r)?(evalDe(r).resuelto?"#86efac":"#fdba74"):"#E4E7EC"}}>
          <div style={{flex:1,minWidth:180,fontSize:13}}>
            {r.closeNote&&<div style={{marginBottom:4}}><strong>Cierre:</strong> {r.closeNote}</div>}
            {evalDe(r)
              ? <div style={{fontWeight:600,color:evalDe(r).resuelto?"#16a34a":"#c2410c"}}>{evalDe(r).resuelto?"👍 El residente confirmó que quedó resuelto":"👎 El residente indicó que NO quedó resuelto"} <span style={{fontWeight:400,color:"#667085",fontSize:11}}>· {fmtD(evalDe(r).date)}</span></div>
              : role==="Residente"
                ? <div style={{fontWeight:600}}>¿Quedó resuelto tu problema?</div>
                : <div style={{color:"#667085",fontSize:12}}>{!r.evalToken?"Cerrada antes de que existiera la confirmación del residente.":tieneCorreo(r)?"Esperando que el residente confirme si quedó resuelto.":"Sin correo de contacto: no se pidió confirmación al residente."}</div>}
          </div>
          {role==="Residente"&&!(r.status==="Cerrada"&&evalDe(r))&&<><button style={BSu(false)} onClick={()=>evaluar(true)}>👍 Sí</button><button style={BW(false)} onClick={()=>evaluar(false)}>👎 No</button></>}
          {can(role,"closeCases")&&<button style={BS(true)} onClick={reabrir}>↺ Reabrir</button>}
        </div>
  );
  const fotosBloque=(type,puedeAgregar)=>{
    const myAtt=[...(r.attachmentsInitial||[]),...atts.filter(a=>a.requestId===r.id)].filter(a=>a.type===type);
    return(
      <div style={{marginTop:10}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:6}}>
          <div style={{fontWeight:600,fontSize:12,color:"#475467"}}>📎 {type==="inicial"?"Fotos del residente":type==="avance"?"Fotos de avance":"Fotos de cierre"} ({myAtt.length})</div>
          {puedeAgregar&&<button style={BS(true)} onClick={()=>setShowEv(type)}>+ Agregar</button>}
        </div>
        {myAtt.length===0?<div style={{color:"#667085",fontSize:12}}>Sin imágenes.</div>:<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{myAtt.map((a,i)=>a.preview?<a key={a.id||i} href={a.preview} target="_blank" rel="noreferrer"><img src={a.preview} alt={a.name||""} style={thumb} onError={ev=>ev.target.style.display="none"}/></a>:<span key={a.id||i} style={{fontSize:11,color:"#667085"}}>{a.name}</span>)}</div>}
      </div>
    );
  };
  const tabs=staff?[
    {id:"info",label:"Información"},
    ...(can(role,"viewEmails")?[{id:"emails",label:"Correos ("+myEmails.length+")"}]:[]),
    {id:"history",label:"Historial ("+safeHistory.length+")"},
  ]:[
    ...(isProv?[]:[{id:"info",label:"Información"}]),
    {id:"tasks",label:"Orden de Trabajo ("+myTasks.length+")"},
    {id:"informe",label:"Informe OT"},
    ...(isProv||role==="Residente"?[]:[{id:"emails",label:"Correos ("+myEmails.length+")"}]),
    ...(isProv?[]:[{id:"history",label:"Historial ("+safeHistory.length+")"}]),
  ];

  return(
    <div>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:12,flexWrap:"wrap"}}>
        <button style={BS(true)} onClick={onBack}>← Volver</button>
        <div style={{flex:1,minWidth:0}}>
          <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}><span style={{fontWeight:700,fontSize:mob?16:20}}>{r.code}</span><PBadge p={r.priority}/><SBadge s={r.status}/></div>
          <div style={{fontSize:11,color:"#475467",marginTop:2}}>{r.category} - Torre {r.tower}/{r.unit}</div>
        </div>
      </div>
      {staff&&r.category==="Control remoto"&&(
        <div style={{...card,background:"#eff6ff",borderColor:"#bfdbfe",padding:12,marginBottom:12}}>
          <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
            <span style={{fontWeight:700,fontSize:13}}>🎛️ Solicitud de control remoto: {r.subcategory||"—"}</span>
            <button style={{...BP(true),marginLeft:"auto"}} onClick={()=>setLinkCtrl(v=>!v)}>{linkCtrl?"Cerrar":"✉ Enviar link de reposición / 2° control"}</button>
          </div>
          <div style={{fontSize:12,color:"#475467",marginTop:4}}>Si solo necesita revisión (pila o programación), resuélvela aquí. Si hay que reponerlo o es un 2° control, envía el link: el residente firma la declaración, paga y la solicitud queda en Comprobantes y controles.</div>
          {linkCtrl&&<div style={{marginTop:10}}><EnviarLinkCtrl sols={[]} showToast={showToast} init={{tipo:r.subcategory==="Segundo control"?"segundo":"perdida",email:r.requesterEmail||"",nombre:r.requesterName||""}} alEnviar={()=>setLinkCtrl(false)}/></div>}
        </div>
      )}
      {/* Datos de contacto rápidos */}
      {staff&&(
        <div style={{fontSize:12,color:"#475467",margin:"-4px 0 12px",display:"flex",gap:10,flexWrap:"wrap"}}>
          <span>👤 {r.requesterName||"—"}</span>
          {porResponder(r)&&<span style={{color:legalColor(r),fontWeight:700}} title="Ley 21.442, art. 18: responder dentro de 20 días corridos">⚖️ {legalTxt(r)}</span>}
          {r.requesterPhone&&<a href={"tel:"+r.requesterPhone} style={{color:"#3b82f6",textDecoration:"none"}}>📞 {r.requesterPhone}</a>}
          {r.requesterEmail&&<span>✉️ {r.requesterEmail}</span>}
          <span style={{color:fueraPlazo(r)?"#c2410c":"#475467",fontWeight:fueraPlazo(r)?600:400}}>⏱ {r.status==="Cerrada"?(enPlazo(r)===null?"—":enPlazo(r)?"Cerrada dentro de plazo":"Cerrada fuera de plazo"):r.status==="Rechazada"?"—":fueraPlazo(r)?"Plazo vencido hace "+atrasoTxt(r):"Plazo "+slaTxt(r.priority)+": vence "+fmt(venceSLA(r))}</span>
        </div>
      )}

      {/* Barra de etapas: para el personal es seleccionable */}
      {staff&&r.status!=="Rechazada"
        ? <PasosSel status={r.status} sel={etapa} onSel={setEtapa} mob={mob}/>
        : !isProv&&<Pasos status={r.status} mob={mob}/>}

      {/* Panel de la etapa seleccionada */}
      {staff&&r.status!=="Rechazada"&&(()=>{
        const iSel=PASOS.indexOf(etapa), iAct=PASOS.indexOf(pasoDe(r.status));
        const estado=r.status==="Cerrada"||iSel<iAct?"hecha":iSel===iAct?"actual":"pendiente";
        const sig=PASOS[iSel+1];
        const titulo={Ingresada:"Recepción y revisión",Asignada:"Asignación",["En proceso"]:"Ejecución del trabajo",Cerrada:"Revisión final y cierre"}[etapa];
        const ayuda={
          Ingresada:"Revisa lo que reportó el residente y confirma la prioridad. Si no corresponde, recházala indicando el motivo.",
          Asignada:"Elige quién se hace cargo y, si se necesita, el proveedor que hará el trabajo.",
          "En proceso":"Es cuando el trabajo se está haciendo. Crea la orden de trabajo para quien lo ejecuta (ya viene propuesta con los datos de la solicitud y la fecha límite según la prioridad) y sube fotos del avance.",
          Cerrada:"Revisa el informe de la orden y las fotos de cierre, y cierra con una nota. El residente recibe un correo y se le pregunta si quedó resuelto.",
        }[etapa];
        const sinResp=!r.assignedTo||r.assignedTo==="Sin asignar";
        // Para pasar más allá de "Asignada" se necesita responsable
        const bloqueo=iSel>PASOS.indexOf("Asignada")&&sinResp&&estado==="pendiente"?"Primero asigna un responsable en la etapa «Asignada».":null;
        const avanzarDesdeActual=sig&&estado==="actual";
        return(
          <div style={{...card,border:"2px solid "+(estado==="actual"?"#3b82f6":"#E4E7EC"),marginBottom:12}}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:8,flexWrap:"wrap",marginBottom:4}}>
              <div style={{fontWeight:700,fontSize:15}}>{titulo}</div>
              <span style={estado==="actual"?bdg("#1d4ed8","#dbeafe"):estado==="hecha"?bdg("#15803d","#dcfce7"):bdg("#475467","#F2F4F7")}>{estado==="actual"?"Etapa actual":estado==="hecha"?"✓ Completada":"Pendiente"}</span>
            </div>
            <div style={{fontSize:12,color:"#475467",marginBottom:12}}>{ayuda}</div>

            {etapa==="Ingresada"&&(
              <div>
                <div style={{fontSize:12,color:"#475467"}}>{r.category}{r.subcategory?" / "+r.subcategory:""} · Torre {r.tower}{r.unit?" / "+r.unit:""}{r.accessPermission?" · ✓ autoriza ingreso al depto.":""}</div>
                <p style={{fontSize:14,color:"#101828",lineHeight:1.6,margin:"8px 0 12px",whiteSpace:"pre-wrap"}}>{r.description||"Sin descripción."}</p>
                {fotosBloque("inicial",false)}
              </div>
            )}

            {etapa==="Ingresada"&&(
              <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"flex-end",marginTop:12,paddingTop:12,borderTop:"1px solid #F2F4F7"}}>
                <div><label style={lbl}>Tipo de problema</label><div style={{fontSize:13,fontWeight:600,padding:"6px 0"}}>{r.category}{r.subcategory?" / "+r.subcategory:""}</div></div>
                {can(role,"assign")&&(
                  <div><label style={lbl}>Prioridad{r.prioAuto?" (automática)":""}</label>
                    <select style={{...sel,width:140}} value={r.priority} onChange={ev=>{const p=ev.target.value;if(p===r.priority)return;upd({priority:p,isUrgent:p==="Emergencia",prioAuto:false},{action:"Prioridad cambiada",from:null,to:null,note:r.priority+" → "+p});showToast("Prioridad: "+p);}}>{PRIORITIES.map(p=><option key={p}>{p}</option>)}</select>
                  </div>
                )}
                <div style={{fontSize:12,color:"#475467",paddingBottom:8}}>Plazo de resolución: <strong>{slaTxt(r.priority)}</strong></div>
                {r.status!=="Cerrada"&&can(role,"changeStatus")&&(
                  rechazando?(
                    <div style={{flexBasis:"100%",display:"flex",gap:6,marginTop:4}}>
                      <input autoFocus style={{...inp,flex:1}} placeholder="Motivo del rechazo (se enviará al residente)" value={motivo} onChange={ev=>setMotivo(ev.target.value)} onKeyDown={ev=>ev.key==="Enter"&&rechazar()}/>
                      <button style={BD(true)} onClick={rechazar}>Rechazar</button>
                      <button style={BS(true)} onClick={()=>{setRechazando(false);setMotivo("");}}>Cancelar</button>
                    </div>
                  ):<button style={{...BD(true),marginLeft:"auto"}} onClick={()=>setRechazando(true)}>✕ Rechazar solicitud</button>
                )}
              </div>
            )}

            {etapa==="Asignada"&&(
              <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"flex-end"}}>
                {can(role,"assign")&&(
                  <div><label style={lbl}>Responsable *</label>
                  <div style={{display:"flex",gap:6}}>
                    <select style={{...sel,width:170}} value={asgn} onChange={ev=>setAsgn(ev.target.value)}>{respList.map(s=><option key={s}>{s}</option>)}</select>
                    <button style={BP(true)} onClick={applyAsgn} disabled={asgn===r.assignedTo}>Asignar</button>
                  </div>
                  <div style={{fontSize:11,color:sinResp?"#d97706":"#16a34a",marginTop:3,fontWeight:600}}>{sinResp?"Sin responsable todavía":"Responsable: "+r.assignedTo}</div></div>
                )}
                {can(role,"assign")&&selectorProveedor}
              </div>
            )}
            {etapa==="Asignada"&&ordenYComenzar&&can(role,"createTask")&&(
              <div style={{marginTop:12}}>
                <div style={{fontSize:12,color:"#475467",marginBottom:6}}>Revisa la orden propuesta y presiona <b>+ Crear Orden</b>: la solicitud pasa a «En proceso» y se avisa al ejecutor.</div>
                <TaskForm requestId={r.id} setTasks={setTasks} showToast={showToast} respAssign={respAssign} usuarios={usuarios} req={r} inline={false}
                  onClose={()=>setOrdenYComenzar(false)} onCreated={()=>{ setOrdenYComenzar(false); moverA("En proceso"); }}/>
              </div>
            )}

            {etapa==="En proceso"&&(
              <div>
                {myTasks.length>0&&(
                  <div style={{marginBottom:10}}>
                    <div style={{fontWeight:600,fontSize:13,marginBottom:8}}>Órdenes de trabajo ({myTasks.length})</div>
                    {myTasks.map(t=><TaskCard key={t.id} task={t} role={role} setTasks={setTasks} deleteTask={deleteTask} showToast={showToast} atts={atts} setAtts={setAtts}/>)}
                  </div>
                )}
                {can(role,"createTask")&&r.status!=="Cerrada"&&<NuevaOrdenPlegable plegado={myTasks.length>0} requestId={r.id} setTasks={setTasks} showToast={showToast} respAssign={respAssign} usuarios={usuarios} req={r}/>}
                {fotosBloque("avance",r.status!=="Cerrada")}
              </div>
            )}

            {etapa==="Cerrada"&&(
              <div style={{marginBottom:10}}>
                {myTasks.length===0
                  ?<div style={{...alrt("warning"),fontSize:12}}>Esta solicitud no tiene órdenes de trabajo. Puedes cerrarla igual: te pediremos el motivo (consulta respondida, duplicada, corresponde a un tercero…) y una nota.</div>
                  :myTasks.map(t=>(
                    <div key={t.id} style={{marginBottom:10}}>
                      <div style={{fontWeight:600,fontSize:13,marginBottom:6}}>{t.title} <span style={{fontWeight:400,fontSize:11,color:(t.informe||"").trim()?"#16a34a":"#d97706"}}>· {(t.informe||"").trim()?"✓ con informe":"falta informe"}</span></div>
                      <InformeInline task={t} setTasks={setTasks} showToast={showToast}/>
                    </div>
                  ))}
                {fotosBloque("cierre",r.status!=="Cerrada")}
              </div>
            )}

            {etapa==="Cerrada"&&r.status==="Cerrada"&&tarjetaCierre}
            {etapa==="Cerrada"&&r.status!=="Cerrada"&&!can(role,"closeCases")&&<div style={{fontSize:12,color:"#667085"}}>Solo la administración puede cerrar solicitudes.</div>}

            {/* Botones de avance */}
            {r.status!=="Cerrada"&&can(role,"changeStatus")&&(
              <div style={{display:"flex",gap:8,justifyContent:"flex-end",flexWrap:"wrap",marginTop:14,paddingTop:12,borderTop:"1px solid #F2F4F7",alignItems:"center"}}>
                {bloqueo&&<span style={{fontSize:12,color:"#d97706",marginRight:"auto"}}>{bloqueo}</span>}
                {estado==="hecha"&&<button style={BS(true)} onClick={()=>moverA(etapa)}>↩ Devolver la solicitud a esta etapa</button>}
                {estado==="pendiente"&&etapa!=="Cerrada"&&<button style={BS(true)} disabled={!!bloqueo} onClick={()=>moverA(etapa)}>Mover la solicitud a esta etapa</button>}
                {(estado==="pendiente"||estado==="actual")&&etapa==="Cerrada"&&can(role,"closeCases")&&<button style={BSu(false)} onClick={()=>setShowCl(true)}>✓ Cerrar solicitud</button>}
                {avanzarDesdeActual&&(sig==="Cerrada"
                  ?(can(role,"closeCases")&&<button style={BSu(false)} onClick={()=>setShowCl(true)}>✓ Cerrar solicitud</button>)
                  :(etapa==="Asignada"&&sig==="En proceso"&&can(role,"createTask")
                    ?<>{!ordenYComenzar&&<button onClick={()=>moverA(sig)} disabled={sinResp} style={{background:"none",border:"none",color:"#475467",cursor:sinResp?"not-allowed":"pointer",fontSize:12,textDecoration:"underline"}} title="Para lo que se resuelve sin orden de trabajo">Avanzar sin orden</button>}
                      <button style={BP(false)} disabled={sinResp||ordenYComenzar} title={sinResp?"Asigna un responsable primero":""} onClick={()=>setOrdenYComenzar(true)}>Crear orden y comenzar →</button></>
                    :<button style={BP(false)} disabled={etapa==="Asignada"&&sinResp} title={etapa==="Asignada"&&sinResp?"Asigna un responsable primero":""} onClick={()=>moverA(sig)}>Avanzar a «{PASO_LBL[sig]}» →</button>))}
              </div>
            )}
          </div>
        );
      })()}

      {/* Residente y otros roles: tarjeta de cierre y siguiente paso */}
      {!staff&&r.status==="Cerrada"&&!isProv&&tarjetaCierre}
      {!staff&&(()=>{const msg=sigPaso(r,role,myTasks.filter(t=>t.status!=="Completada"&&t.status!=="Cancelada"&&!(t.informe||"").trim()).length);return msg?<div style={{...alrt("info"),marginBottom:12,fontSize:13}}>💡 {msg}</div>:null;})()}
      {r.status==="Rechazada"&&staff&&can(role,"changeStatus")&&<div style={{marginBottom:12}}><button style={BS(true)} onClick={()=>moverA("Ingresada")}>↺ Volver a revisar esta solicitud</button></div>}
      <Tabs tabs={tabs} active={tab} onChange={setTab}/>
      {tab==="info"&&(
        <div style={{display:"grid",gridTemplateColumns:mob?"1fr":"1fr 1fr",gap:12}}>
          <div style={card}><div style={{fontWeight:600,fontSize:13,marginBottom:8}}>Solicitante</div><IR l="Nombre" v={r.requesterName}/><IR l="Correo" v={r.requesterEmail}/><IR l="Telefono" v={r.requesterPhone}/><IR l="Torre" v={r.tower}/><IR l="Unidad" v={r.unit}/>{r.affectedTowers&&<IR l="Torres afectadas" v={r.affectedTowers}/>}</div>
          <div style={card}><div style={{fontWeight:600,fontSize:13,marginBottom:8}}>Caso</div><IR l="Categoria" v={(r.category||"")+" / "+(r.subcategory||"")}/><IR l="Responsable" v={r.assignedTo}/><IR l="Proveedor" v={r.proveedor||"—"}/><IR l="Creacion" v={fmt(r.createdAt)}/><IR l={"Plazo ("+slaTxt(r.priority)+")"} v={(()=>{const v=venceSLA(r);if(!v)return "—";if(r.status==="Cerrada"){const e=enPlazo(r);return e===null?"—":e?"✓ Cerrada dentro de plazo":"Cerrada fuera de plazo";}if(r.status==="Rechazada")return "—";return fueraPlazo(r)?"⚠ Vencido hace "+atrasoTxt(r):"Vence "+fmt(v);})()}/>{fechaAsig(r)&&<IR l="Tiempo hasta asignar" v={fmtHoras(horasAsignar(r))}/>}</div>
          <div style={{...card,gridColumn:"1/-1"}}><div style={{fontWeight:600,fontSize:13,marginBottom:8}}>Descripcion</div><p style={{fontSize:13,color:"#374151",lineHeight:1.6,margin:0}}>{r.description||"Sin descripcion."}</p></div>
          <div style={{...card,gridColumn:"1/-1"}}>
            <div style={{fontWeight:600,fontSize:13,marginBottom:8}}>Comentarios ({safeComments.length})</div>
            {safeComments.map((c,i)=>(
              <div key={c.id||i} style={{borderLeft:"3px solid #E4E7EC",paddingLeft:10,marginBottom:10}}>
                <div style={{display:"flex",gap:6,marginBottom:3,flexWrap:"wrap"}}><strong style={{fontSize:12}}>{c.user}</strong><span style={{fontSize:12,color:"#667085",marginLeft:"auto"}}>{fmt(c.date)}</span></div>
                <p style={{margin:0,fontSize:13}}>{c.text}</p>
              </div>
            ))}
            {can(role,"comment")&&(
              <div style={{marginTop:10,display:"flex",gap:8}}>
                <input style={{...inp,flex:1}} placeholder="Comentario..." value={comment} onChange={ev=>setComment(ev.target.value)} onKeyDown={ev=>ev.key==="Enter"&&addCmt()}/>
                <button style={BP(true)} onClick={addCmt}>Enviar</button>
              </div>
            )}
          </div>
        </div>
      )}
      {tab==="history"&&(
        <div style={card}>
          {safeHistory.length===0?<Empty msg="Sin historial"/>:(
            <div>{[...safeHistory].reverse().map((h,i)=>(
              <div key={i} style={{paddingLeft:16,paddingBottom:14,borderLeft:"2px solid #E4E7EC",marginLeft:4}}>
                <div style={{fontSize:13,fontWeight:600}}>{h.action}</div>
                {h.from&&h.to&&<div style={{fontSize:11,color:"#475467",marginTop:2}}><SBadge s={h.from}/> → <SBadge s={h.to}/></div>}
                {h.note&&<div style={{fontSize:12,color:"#374151",marginTop:3,fontStyle:"italic"}}>“{h.note}”</div>}
                <div style={{fontSize:12,color:"#667085",marginTop:2}}>{fmt(h.date)} - {h.user}</div>
              </div>
            ))}</div>
          )}
        </div>
      )}
      {tab==="tasks"&&(
        <div>
          {!isProv&&(()=>{
            const allAtts=[...(r.attachmentsInitial||[]),...atts.filter(a=>a.requestId===r.id)];
            return ["inicial","avance","cierre"].map(type=>{
              const myAtt=allAtts.filter(a=>a.type===type);
              return(
                <div key={type} style={card}>
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
                    <div style={{fontWeight:600,fontSize:13}}>📎 {type==="inicial"?"Fotos iniciales":type==="avance"?"Fotos de avance":"Fotos de cierre"}</div>
                    {r.status!=="Cerrada"&&<button style={BS(true)} onClick={()=>setShowEv(type)}>+ Agregar</button>}
                  </div>
                  {myAtt.length===0?<div style={{color:"#667085",fontSize:13}}>Sin imágenes.</div>:<div style={{display:"flex",gap:10,flexWrap:"wrap"}}>{myAtt.map((a,i)=><img key={a.id||i} src={a.preview} alt={a.name||""} style={thumb} onError={ev=>ev.target.style.display="none"}/>)}</div>}
                </div>
              );
            });
          })()}
          {can(role,"createTask")&&<NuevaOrdenPlegable plegado={myTasks.length>0} requestId={r.id} setTasks={setTasks} showToast={showToast} respAssign={respAssign} usuarios={usuarios} req={r}/>}
          {myTasks.length===0&&!can(role,"createTask")&&<Empty msg="Sin órdenes de trabajo"/>}
          {myTasks.length>0&&(
            <div style={{marginTop:8}}>
              <div style={{fontWeight:600,fontSize:13,marginBottom:10,color:"#374151"}}>Órdenes ({myTasks.length})</div>
              {myTasks.map(t=><TaskCard key={t.id} task={t} role={role} setTasks={setTasks} deleteTask={deleteTask} showToast={showToast} atts={atts} setAtts={setAtts}/>)}
            </div>
          )}
        </div>
      )}
      {tab==="informe"&&(
        myTasks.length===0?<Empty msg="No hay órdenes de trabajo para reportar."/>:myTasks.map(t=>{
          const allAtts=[...(r.attachmentsInitial||[]),...atts.filter(a=>a.requestId===r.id)];
          // Mostrar solo la orden correspondiente si soy ejecutor
          const miOrden=isEjecutor&&(t.ejecutor===nombre||t.ejecutor===email);
          if(isEjecutor&&!miOrden) return null;
          return(
            <div key={t.id}>
              {/* Resumen de la orden siempre visible en modo ejecutor */}
              {isEjecutor&&(
                <div style={{...card,background:"#eef2ff",border:"2px solid #6366f1",marginBottom:12}}>
                  <div style={{fontWeight:700,fontSize:14,color:"#4338ca",marginBottom:6}}>📋 Mi Orden de Trabajo</div>
                  <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
                    <div>
                      <div style={{fontWeight:600,fontSize:13}}>{t.title}</div>
                      <div style={{fontSize:12,color:"#475467",marginTop:2}}>👤 Responsable: {t.responsible}</div>
                      <div style={{fontSize:12,color:"#6366f1"}}>🔧 Ejecutor: {t.ejecutor}</div>
                      {t.desc&&<div style={{fontSize:12,color:"#374151",marginTop:4}}>{t.desc}</div>}
                    </div>
                    <div style={{display:"flex",flexDirection:"column",gap:4,alignItems:"flex-end"}}>
                      <PBadge p={t.priority}/>
                      <SBadge s={t.status}/>
                      {t.dueDate&&<span style={{fontSize:11,color:"#475467"}}>📅 {fmtD(t.dueDate)}</span>}
                    </div>
                  </div>
                  {/* Info solicitud */}
                  <div style={{marginTop:10,padding:"8px 10px",background:"#fff",borderRadius:8,border:"1px solid #c7d2fe"}}>
                    <div style={{fontSize:11,color:"#475467",marginBottom:4}}>Solicitud relacionada</div>
                    <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
                      <span style={{fontWeight:700,color:"#6366f1"}}>{r.code}</span>
                      <span style={{fontSize:12}}>{r.category} — {r.subcategory}</span>
                      <SBadge s={r.status}/>
                    </div>
                    <div style={{fontSize:11,color:"#475467",marginTop:4}}>{r.description?.slice(0,100)}{r.description?.length>100?"...":""}</div>
                  </div>
                </div>
              )}
              {["avance","cierre"].map(type=>{
                const myAtt=allAtts.filter(a=>a.type===type);
                return(
                  <div key={type} style={card}>
                    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:10}}>
                      <div style={{fontWeight:600,fontSize:13}}>📎 {type==="avance"?"Fotos de avance":"Fotos de cierre"}</div>
                      {r.status!=="Cerrada"&&<button style={BS(true)} onClick={()=>setShowEv(type)}>+ Agregar</button>}
                    </div>
                    {myAtt.length===0
                      ?<div style={{color:"#667085",fontSize:13}}>Sin imágenes.</div>
                      :<div style={{display:"flex",gap:10,flexWrap:"wrap"}}>{myAtt.map((a,i)=><img key={a.id||i} src={a.preview} alt={a.name||""} style={thumb} onError={ev=>ev.target.style.display="none"}/>)}</div>
                    }
                  </div>
                );
              })}
              <InformeInline task={t} setTasks={setTasks} showToast={showToast}/>
            </div>
          );
        })
      )}
      {!isProv&&tab==="emails"&&(
        <div style={card}>
          {myEmails.length===0?<Empty msg="Sin correos"/>:myEmails.map((em,i)=>(
            <div key={em.id||i} style={{borderBottom:"1px solid #F2F4F7",padding:"10px 0"}}>
              <div style={{display:"flex",gap:6,alignItems:"center",marginBottom:3,flexWrap:"wrap"}}><span style={{fontWeight:600,fontSize:12,flex:1}}>{em.subject}</span><span style={bdg("#6366f1","#eef2ff")}>{em.type}</span></div>
              <div style={{fontSize:12,color:"#475467"}}>{em.to} - {fmt(em.date)}</div>
              <div style={{fontSize:11,background:"#F9FAFB",padding:"4px 8px",borderRadius:4,marginTop:4}}>{em.body}</div>
            </div>
          ))}
        </div>
      )}
      {showTF&&<TaskForm requestId={r.id} setTasks={setTasks} showToast={showToast} onClose={()=>setShowTF(false)} respAssign={respAssign} usuarios={usuarios} req={r} inline={false}/>}
      {showEv&&<EvidModal type={showEv} requestId={r.id} role={role} atts={atts} setAtts={setAtts} showToast={showToast} onClose={()=>setShowEv(null)}/>}
      {showCl&&<CloseModal req={r} atts={atts} setAtts={setAtts} role={role} sinOrden={myTasks.filter(t=>t.status!=="Cancelada").length===0} pendientes={myTasks.filter(t=>t.status!=="Completada"&&t.status!=="Cancelada").length} onClose={()=>setShowCl(false)} onConfirm={closeFinal} showToast={showToast}/>}
    </div>
  );
}

// ── TaskForm ───────────────────────────────────────────────────────────────
function DescCorta({texto}){
  const [ver,setVer]=useState(false), largo=String(texto).length>140;
  return(<div style={{fontSize:12,color:"#374151",marginBottom:10}}>
    <span style={ver||!largo?{}:{display:"-webkit-box",WebkitLineClamp:2,WebkitBoxOrient:"vertical",overflow:"hidden"}}>{texto}</span>
    {largo&&<button onClick={()=>setVer(v=>!v)} style={{background:"none",border:"none",color:"#2563eb",cursor:"pointer",fontSize:11,padding:0}}>{ver?"ver menos":"ver más"}</button>}
  </div>);
}

// Si la solicitud ya tiene órdenes, el formulario de una nueva queda oculto tras un botón (evita repetir los mismos datos en pantalla)
function NuevaOrdenPlegable({plegado,...p}){
  const [abierto,setAbierto]=useState(false);
  useEffect(()=>{ if(!plegado) setAbierto(false); },[plegado]);
  if(plegado&&!abierto) return <button style={{...BS(true),marginBottom:10}} onClick={()=>setAbierto(true)}>＋ Agregar otra orden de trabajo</button>;
  return <TaskForm {...p} inline={!plegado} onClose={()=>setAbierto(false)}/>;
}

function TaskForm({requestId,setTasks,showToast,onClose,respAssign,usuarios,req,inline,onCreated}){
  const todos=(usuarios||[]).filter(u=>u.active).map(u=>u.nombre);
  const respAuto=req?.assignedTo&&req.assignedTo!=="Sin asignar"?req.assignedTo:((respAssign&&respAssign[0])||"");
  // Propuesta desde la solicitud: título, descripción, prioridad y fecha límite según el plazo de esa prioridad (editables)
  const propuesta=()=>{
    if(!req) return {title:"",desc:"",dueDate:"",priority:"Media"};
    const tipo=(req.subcategory||req.category||"Trabajo").trim();
    const lugar=req.tower?(" · Torre "+req.tower+(req.unit?" / "+req.unit:"")):"";
    const vence=venceSLA(req); const hoy=new Date();
    const lim=vence&&vence>hoy?vence:new Date(hoy.getTime()+(SLA_H[req.priority]||72)*3600000);
    const ymd=d=>d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
    return {title:tipo+lugar+(req.code?" ("+req.code+")":""),desc:(req.description||"").trim(),dueDate:ymd(lim),priority:PRIORITIES.includes(req.priority)?req.priority:"Media"};
  };
  // El ejecutor es el proveedor elegido en «Asignada» (si hay); no se vuelve a preguntar
  const ejecAuto=req&&req.proveedor?req.proveedor:"";
  const initF=()=>({...propuesta(),responsible:respAuto,ejecutor:ejecAuto});
  const deAsignacion=!!(req&&respAuto&&ejecAuto);
  const [cambiarQuien,setCambiarQuien]=useState(false);
  const [f,setF]=useState(initF());
  const submit=async()=>{
    if(!f.title){showToast("Ingrese titulo","error");return;}
    const newTask={id:"t"+uid(),requestId,comments:[],attachments:[],materials:[],status:"Ingresada",informe:"",tiempoUsado:"",...f};
    setTasks(p=>[...p,newTask]); showToast(onCreated?"Orden creada · solicitud en proceso":"Orden creada");
    if(onCreated) onCreated(newTask); else if(inline) setF(initF()); else onClose();
    if(f.ejecutor){
      try{
        const _exSnap=await getDocs(query(collection(fbDb,"usuarios"),where("nombre","==",f.ejecutor),where("active","==",true)));
        const res={json:()=>_exSnap.docs.map(d=>d.data())};
        const users=await res.json(); const u=users&&users[0];
        if(u?.email) await sendMail(u.email,"[CondoAdmin] Nueva orden asignada","Hola "+u.nombre+", orden: "+f.title+(req?"\nSolicitud: "+req.code:""));
      }catch(_){}
    }
  };
  return(
    <div style={{...card,border:"2px solid #3b82f6",marginBottom:12}}>
      <div style={{display:"flex",justifyContent:"space-between",marginBottom:10}}><div style={{fontWeight:600,fontSize:13}}>Nueva Orden de Trabajo</div>{!inline&&<button style={BG(true)} onClick={onClose}>✕</button>}</div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
        <div style={{...fg,gridColumn:"1/-1"}}><label style={lbl}>Trabajo *{req?<span style={{fontWeight:400,color:"#667085"}}> · propuesto desde la solicitud, puedes cambiarlo</span>:null}</label><input style={inp} placeholder="Describe el trabajo..." value={f.title} onChange={ev=>setF(p=>({...p,title:ev.target.value}))}/></div>
        <div style={{...fg,gridColumn:"1/-1"}}><label style={lbl}>Descripción</label><textarea style={{...inp,height:60,resize:"vertical"}} value={f.desc} onChange={ev=>setF(p=>({...p,desc:ev.target.value}))}/></div>
        {deAsignacion&&!cambiarQuien
          ?<div style={{...fg,gridColumn:"1/-1",fontSize:12,color:"#475467"}}>Responsable: <b>{f.responsible}</b> · Ejecutor: <b>{f.ejecutor}</b> <span style={{color:"#667085"}}>(de la Asignación)</span> · <button type="button" onClick={()=>setCambiarQuien(true)} style={{background:"none",border:"none",color:"#3b82f6",cursor:"pointer",padding:0,fontSize:12}}>cambiar</button></div>
          :<>
        <div style={fg}><label style={lbl}>Responsable</label><select style={sel} value={f.responsible} onChange={ev=>setF(p=>({...p,responsible:ev.target.value}))}>{[...new Set([f.responsible,...(respAssign||[])].filter(Boolean))].map(r=><option key={r}>{r}</option>)}</select></div>
        <div style={fg}><label style={lbl}>Ejecutor</label><select style={sel} value={f.ejecutor} onChange={ev=>setF(p=>({...p,ejecutor:ev.target.value}))}><option value="">Sin asignar</option>{[...new Set([f.ejecutor,...todos].filter(Boolean))].map(r=><option key={r}>{r}</option>)}</select></div>
          </>}
        <div style={fg}><label style={lbl}>Fecha límite</label><input type="date" style={inp} value={f.dueDate} onChange={ev=>setF(p=>({...p,dueDate:ev.target.value}))}/></div>
        <div style={fg}><label style={lbl}>Prioridad</label><select style={sel} value={f.priority} onChange={ev=>setF(p=>({...p,priority:ev.target.value}))}>{PRIORITIES.map(p=><option key={p}>{p}</option>)}</select></div>
      </div>
      <button style={BP(true)} onClick={submit}>+ Crear Orden</button>
    </div>
  );
}

// ── TaskCard ───────────────────────────────────────────────────────────────
function TaskCard({task,role,setTasks,deleteTask,showToast,atts,setAtts}){
  const [cmt,setCmt]=useState("");
  const [showEv,setShowEv]=useState(false);
  const safeComments=task.comments||[];
  const safeMaterials=task.materials||[];
  const safeAtts=task.attachments||[];
  const upd=ch=>setTasks(p=>p.map(t=>t.id===task.id?{...t,...ch}:t));
  const addC=()=>{if(!cmt.trim()) return;upd({comments:[...safeComments,{user:role,date:new Date().toISOString(),text:cmt}]});setCmt("");};
  const resolve=()=>{if(!safeAtts.some(a=>a.type==="cierre")){showToast("Cargue imagen de cierre","error");return;}upd({status:"Completada"});showToast("Orden completada");};
  return(
    <div style={{...card,marginBottom:10,borderLeft:"4px solid "+(PC[task.priority]||"#E4E7EC")}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:8,marginBottom:10}}>
        <div style={{minWidth:0}}>
          <div style={{fontWeight:600,fontSize:13,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{task.title}</div>
          <div style={{fontSize:11,color:"#475467",marginTop:2}}>👤 {task.responsible}{task.ejecutor&&" · 🔧 "+task.ejecutor} · {task.dueDate?fmtD(task.dueDate):"Sin fecha"}</div>
        </div>
        <div style={{display:"flex",gap:6,alignItems:"center",flexShrink:0}}><PBadge p={task.priority}/><SBadge s={task.status}/></div>
      </div>
      {task.desc&&<DescCorta texto={task.desc}/>}
      {safeComments.map((c,i)=>(
        <div key={i} style={{fontSize:11,marginBottom:6,paddingLeft:8,borderLeft:"2px solid #E4E7EC"}}>
          <strong>{c.user}</strong> <span style={{color:"#667085"}}>{fmt(c.date)}</span><br/>{c.text}
        </div>
      ))}
      <MatPanel materials={safeMaterials} setMaterials={ms=>upd({materials:ms})} readOnly={!can(role,"changeStatus")&&!can(role,"resolveTask")}/>
      <div style={{display:"flex",gap:6,marginTop:10,flexWrap:"wrap"}}>
        <input style={{...inp,flex:1,minWidth:100,fontSize:12}} placeholder="Comentario..." value={cmt} onChange={ev=>setCmt(ev.target.value)} onKeyDown={ev=>ev.key==="Enter"&&addC()}/>
        <button style={BS(true)} onClick={addC}>Enviar</button>
        <button style={BS(true)} onClick={()=>setShowEv(true)}>📷</button>
        {task.status!=="Completada"&&(can(role,"resolveTask")||can(role,"changeStatus"))&&<button style={BSu(true)} onClick={resolve}>✓ Completar</button>}
        {can(role,"manageConfig")&&deleteTask&&<button style={BD(true)} onClick={async ()=>{if(await confirmar("¿Eliminar esta orden?"))deleteTask(task.id);}}>🗑 Eliminar</button>}
      </div>
      {showEv&&<EvidModal type="cierre" requestId={task.requestId} role={role} atts={atts} setAtts={setAtts} showToast={showToast} onClose={()=>setShowEv(false)} taskId={task.id} setTasks={setTasks}/>}
    </div>
  );
}

// ── InformeInline ──────────────────────────────────────────────────────────
function InformeInline({task,setTasks,showToast}){
  const [f,setF]=useState({
    texto:task.informe||"",
    fechaEjecucion:task.fechaEjecucion||hoyISO(),
    horaInicio:task.horaInicio||"",horaTermino:task.horaTermino||"",
    herramientas:task.herramientas||"",estadoFinal:task.estadoFinal||"Resuelto",
    requiereSeguimiento:task.requiereSeguimiento||false,observaciones:task.observaciones||"",
    nombreEjecutor:task.nombreEjecutor||task.ejecutor||"",vistoBueno:task.vistoBueno||false
  });
  const setFld=(k,v)=>setF(p=>({...p,[k]:v}));
  const [esc,setEsc]=useState(false);
  const recRef=useRef(null);
  const iniciarVoz=()=>{
    const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!SR){alert("Usa Chrome");return;}
    const rec=new SR(); rec.lang="es-CL"; rec.continuous=true; rec.interimResults=false;
    rec.onresult=ev=>{const t=Array.from(ev.results).map(x=>x[0].transcript).join(" ");setFld("texto",(f.texto?f.texto+" ":"")+t);};
    rec.onerror=()=>setEsc(false); rec.onend=()=>setEsc(false);
    recRef.current=rec; rec.start(); setEsc(true);
  };
  const detenerVoz=()=>{if(recRef.current)recRef.current.stop();setEsc(false);};
  const guardar=()=>{
    if(!f.texto.trim()){showToast("Ingrese la descripción","error");return;}
    if(!f.vistoBueno){showToast("Debe confirmar el trabajo realizado","error");return;}
    setTasks(p=>p.map(t=>t.id===task.id?{...t,...f,informe:f.texto}:t));
    showToast("Informe guardado");
  };
  return(
    <div style={{...card,marginBottom:16}}>
      <div style={{fontWeight:700,fontSize:14,marginBottom:4}}>{task.title}</div>
      <div style={{fontSize:11,color:"#475467",marginBottom:12}}>👤 {task.responsible}{task.ejecutor&&" · 🔧 "+task.ejecutor} · <SBadge s={task.status}/></div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10,marginBottom:12}}>
        <div style={fg}><label style={lbl}>Fecha</label><input type="date" style={inp} value={f.fechaEjecucion} onChange={ev=>setFld("fechaEjecucion",ev.target.value)}/></div>
        <div style={fg}><label style={lbl}>Hora inicio</label><input type="time" style={inp} value={f.horaInicio} onChange={ev=>setFld("horaInicio",ev.target.value)}/></div>
        <div style={fg}><label style={lbl}>Hora término</label><input type="time" style={inp} value={f.horaTermino} onChange={ev=>setFld("horaTermino",ev.target.value)}/></div>
      </div>
      <div style={fg}><label style={lbl}>Descripción *</label><textarea style={{...inp,height:100,resize:"vertical"}} placeholder="Describe lo que se realizó..." value={f.texto} onChange={ev=>setFld("texto",ev.target.value)}/></div>
      <div style={{display:"flex",gap:8,marginBottom:12}}>
        {esc?<button style={{...BD(false),flex:1,justifyContent:"center"}} onClick={detenerVoz}>⏹ Detener</button>:<button style={{...BPu(false),flex:1,justifyContent:"center"}} onClick={iniciarVoz}>🎤 Dictar por voz</button>}
        {esc&&<div style={{display:"flex",alignItems:"center",gap:6,fontSize:12,color:"#ef4444"}}>⏺ Escuchando...</div>}
      </div>
      <div style={fg}><label style={lbl}>Herramientas</label><input style={inp} placeholder="ej: Taladro, Multímetro..." value={f.herramientas} onChange={ev=>setFld("herramientas",ev.target.value)}/></div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:12}}>
        {ESTADOS_INFORME.map(est=>{
          const isSel=f.estadoFinal===est;
          const color=est==="Resuelto"?"#10b981":est==="Resuelto parcialmente"?"#f59e0b":"#ef4444";
          const bg=est==="Resuelto"?"#f0fdf4":est==="Resuelto parcialmente"?"#fffbeb":"#fef2f2";
          return <button key={est} onClick={()=>setFld("estadoFinal",est)} style={{padding:"6px 12px",borderRadius:8,fontSize:12,fontWeight:600,cursor:"pointer",border:"2px solid "+(isSel?color:"#E4E7EC"),background:isSel?bg:"#f9fafb",color:isSel?color:"#6b7280"}}>{est==="Resuelto"?"✅":est==="Resuelto parcialmente"?"⚠️":"🔄"} {est}</button>;
        })}
      </div>
      <div style={fg}><label style={lbl}>Observaciones</label><textarea style={{...inp,height:60,resize:"vertical"}} value={f.observaciones} onChange={ev=>setFld("observaciones",ev.target.value)}/></div>
      <div style={{...fg,display:"flex",gap:8,alignItems:"center"}}><input type="checkbox" id={"seg"+task.id} checked={f.requiereSeguimiento} onChange={ev=>setFld("requiereSeguimiento",ev.target.checked)}/><label htmlFor={"seg"+task.id} style={{fontSize:13,cursor:"pointer"}}>⚠️ Requiere seguimiento posterior</label></div>
      <div style={fg}><label style={lbl}>Nombre del ejecutor</label><input style={inp} value={f.nombreEjecutor} onChange={ev=>setFld("nombreEjecutor",ev.target.value)}/></div>
      <div style={{...fg,display:"flex",gap:8,alignItems:"center",background:"#f0fdf4",padding:"10px 12px",borderRadius:8,border:"1px solid #86efac"}}><input type="checkbox" id={"vb"+task.id} checked={f.vistoBueno} onChange={ev=>setFld("vistoBueno",ev.target.checked)}/><label htmlFor={"vb"+task.id} style={{fontSize:13,cursor:"pointer",color:"#16a34a"}}>✓ Confirmo que el trabajo fue realizado</label></div>
      <div style={{display:"flex",justifyContent:"flex-end",marginTop:14}}><button style={BSu(true)} onClick={guardar}>💾 Guardar informe</button></div>
    </div>
  );
}

// ── MatPanel ───────────────────────────────────────────────────────────────
function MatPanel({materials,setMaterials,readOnly}){
  const [showAdd,setShowAdd]=useState(false);
  const [nm,setNm]=useState({name:"",qty:1,unit:INV_UNITS[0],cost:0,status:"Por adquirir"});
  const addMat=()=>{if(!nm.name) return;setMaterials(p=>[...p,{id:"m"+uid(),...nm}]);setNm({name:"",qty:1,unit:INV_UNITS[0],cost:0,status:"Por adquirir"});setShowAdd(false);};
  const safeMat=materials||[];
  return(
    <div style={{marginTop:12}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:8}}>
        <span style={{fontWeight:600,fontSize:12}}>Materiales ({safeMat.length})</span>
        {!readOnly&&<button style={BS(true)} onClick={()=>setShowAdd(p=>!p)}>+ Agregar</button>}
      </div>
      {showAdd&&!readOnly&&(
        <div style={{background:"#F9FAFB",borderRadius:8,padding:10,marginBottom:10,border:"1px solid #E4E7EC"}}>
          <div style={{display:"grid",gridTemplateColumns:"2fr 1fr 1fr",gap:8,marginBottom:8}}>
            <input style={inp} placeholder="Material *" value={nm.name} onChange={ev=>setNm(p=>({...p,name:ev.target.value}))}/>
            <input type="number" style={inp} value={nm.qty} min="1" onChange={ev=>setNm(p=>({...p,qty:Math.max(1,+ev.target.value)}))}/>
            <select style={sel} value={nm.unit} onChange={ev=>setNm(p=>({...p,unit:ev.target.value}))}>{INV_UNITS.map(u=><option key={u}>{u}</option>)}</select>
          </div>
          <div style={{display:"flex",gap:8}}><button style={BP(true)} onClick={addMat}>Agregar</button><button style={BG(true)} onClick={()=>setShowAdd(false)}>✕</button></div>
        </div>
      )}
      {safeMat.length===0&&!showAdd&&<div style={{fontSize:12,color:"#667085"}}>Sin materiales.</div>}
      {safeMat.map(m=>(
        <div key={m.id} style={{display:"flex",alignItems:"center",gap:8,padding:"6px 0",borderBottom:"1px solid #F2F4F7",flexWrap:"wrap"}}>
          <div style={{flex:1}}><div style={{fontSize:12,fontWeight:600}}>{m.name}</div><div style={{fontSize:11,color:"#475467"}}>{m.qty} {m.unit}</div></div>
          {readOnly
            ?<span style={{...bdg(MAT_COLOR[m.status],MAT_COLOR[m.status]+"18"),fontSize:12}}>{m.status}</span>
            :<div style={{display:"flex",gap:4}}>
              {MAT_STATUS.map(s=>(
                <button key={s} onClick={()=>setMaterials(p=>p.map(x=>x.id===m.id?{...x,status:s}:x))} style={{padding:"3px 8px",borderRadius:99,fontSize:12,border:"1.5px solid "+(m.status===s?MAT_COLOR[s]:"#E4E7EC"),color:m.status===s?MAT_COLOR[s]:"#667085",background:m.status===s?MAT_COLOR[s]+"18":"transparent",cursor:"pointer"}}>{s}</button>
              ))}
              <button style={BG(true)} onClick={()=>setMaterials(p=>p.filter(x=>x.id!==m.id))}>✕</button>
            </div>
          }
        </div>
      ))}
    </div>
  );
}

// ── EvidModal ──────────────────────────────────────────────────────────────
function EvidModal({type,requestId,role,atts,setAtts,showToast,onClose,taskId,setTasks}){
  const [previews,setPrev]=useState([]);
  const [rawFiles,setRawFiles]=useState([]);
  const [comment,setCmt]=useState("");
  const [uploading,setUploading]=useState(false);
  const fileRef=useRef();
  const handleFiles=ev=>{
    const files=Array.from(ev.target.files);
    files.forEach(fi=>setPrev(p=>[...p,{name:fi.name,url:URL.createObjectURL(fi)}]));
    setRawFiles(p=>[...p,...files]);
  };
  const save=async()=>{
    if(!previews.length){showToast("Seleccione imagen","error");return;}
    setUploading(true);
    try{
      const uploaded=await Promise.all(previews.map(async(pv,i)=>{
        const path=requestId+"/"+type+"/"+uid()+"_"+pv.name;
        let url=null;
        try{ if(rawFiles[i]) url=await uploadImg(rawFiles[i],path); }catch(_){}
        // Si no se pudo subir al almacenamiento, se guarda una versión chica (no la foto completa)
        if(!url&&rawFiles[i]) url=await achicarFoto(rawFiles[i],1024,0.6);
        return{id:"a"+uid(),requestId,type,name:pv.name,date:new Date().toISOString(),user:role,comment,preview:url};
      }));
      setAtts(prev=>[...prev,...uploaded]);
      if(taskId&&setTasks) setTasks(prev=>prev.map(t=>t.id===taskId?{...t,attachments:[...(t.attachments||[]),...uploaded]}:t));
      showToast(previews.length+" imagen(es) guardada(s)"); onClose();
    }catch(_){showToast("Error al subir","error");}
    setUploading(false);
  };
  return(
    <div style={MSt}>
      <div style={{background:"#fff",borderRadius:12,width:"100%",maxWidth:480,padding:"20px",marginTop:16}}>
        <div style={{display:"flex",justifyContent:"space-between",marginBottom:14}}><h3 style={{margin:0,fontSize:14}}>📷 Evidencia - {type}</h3><button style={BG(true)} onClick={onClose}>✕</button></div>
        <input ref={fileRef} type="file" accept="image/*" multiple style={{display:"none"}} onChange={handleFiles}/>
        <div style={{border:"2px dashed #d1d5db",borderRadius:8,padding:20,textAlign:"center",cursor:"pointer",marginBottom:12,background:"#F9FAFB"}} onClick={()=>fileRef.current.click()}><div style={{fontSize:32,marginBottom:6}}>📷</div><div style={{fontSize:12,color:"#475467"}}>Toca para seleccionar imágenes</div></div>
        {previews.length>0&&(
          <div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:10}}>
            {previews.map((pv,i)=>(
              <div key={i} style={{position:"relative"}}>
                <img src={pv.url} alt={pv.name} style={{...thumb,width:80,height:64}}/>
                <button onClick={()=>{setPrev(pr=>pr.filter((_,j)=>j!==i));setRawFiles(fs=>fs.filter((_,j)=>j!==i));}} style={{position:"absolute",top:-4,right:-4,background:"#ef4444",color:"#fff",border:"none",borderRadius:"50%",width:16,height:16,cursor:"pointer",fontSize:12}}>✕</button>
              </div>
            ))}
          </div>
        )}
        <div style={fg}><label style={lbl}>Comentario</label><input style={inp} value={comment} onChange={ev=>setCmt(ev.target.value)} placeholder="Descripción..."/></div>
        <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}><button style={BS(true)} onClick={onClose}>Cancelar</button><button style={BP(true)} onClick={save} disabled={uploading}>{uploading?"Subiendo...":"Guardar"}</button></div>
      </div>
    </div>
  );
}

// ── CloseModal ─────────────────────────────────────────────────────────────
const MOTIVOS_SIN_ORDEN=["Consulta respondida","Duplicada","Corresponde a un tercero (Esval, Chilquinta, municipalidad…)","Resuelta en el momento (sin orden)","Otro"];
// Comprobantes (sitio del edificio) y Parking, abiertos dentro de CondoAdmin con la misma sesión:
// se les envía el token del usuario y lo validan contra su rol en CondoAdmin. No vuelven a pedir clave.
let vistaInicial=(()=>{ try{ const v=new URLSearchParams(window.location.search).get("ir"); return ["permisos","requests","copropietarios","parking","tasks","cobranza"].includes(v)?v:null; }catch(_){ return null; } })();
const GAS_EDIFICIO="https://script.google.com/macros/s/AKfycbxKRCFQItt75ZYhqNVhY4y691BYD62uV8wSOxfC3RFN8KJvdNJS_1TbvP-72GXpIAUV/exec";
// ── Comprobantes (recibos, pagos, controles) ───────────────────────────────
// Los datos y los PDF los maneja el código de Google del edificio; CondoAdmin le manda la sesión del usuario.
// El servidor responde {ok:true, resultado:{...}} aunque la operación falle adentro: se revisa también el resultado
const gasPost=async payload=>{ const t=await fbAuth.currentUser?.getIdToken(); const r=await fetch(GAS_EDIFICIO,{method:"POST",body:JSON.stringify({...payload,clave:t})});
  let j; try{ j=await r.json(); }catch{ return {ok:false,error:"El servidor no respondió bien ("+r.status+")"}; }
  const x=j&&j.resultado;
  if(j&&j.ok&&x&&typeof x==="object"&&(x.ok===false||x.guardado===false||(x.error&&!x.pdfUrl))) return {ok:false,error:x.error||"La operación no se completó",resultado:x};
  return j; };
const gasListar=async hoja=>{ const t=await fbAuth.currentUser?.getIdToken(); const j=await (await fetch(GAS_EDIFICIO+"?accion=listar&hoja="+encodeURIComponent(hoja)+"&clave="+encodeURIComponent(t||""))).json(); if(!j.ok) throw new Error(j.error||"No se pudo cargar"); return j.data||[]; };
const DIRECCIONES_ED=["3 Oriente 1080","3 Oriente 1060","12 Norte 1054","12 Norte 1052","12 Norte 1036","12 Norte 1038","4 Oriente 1061","4 Oriente 1081"];
const DEPTOS_ED=["A1","B2","C3","D4","E5","E6","F5","F6","G7","H8"];
const fechaLarga=iso=>{ if(!iso) return ""; const [y,m,d]=iso.split("-"); return parseInt(d)+" de "+["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"][parseInt(m)-1]+" de "+y; };

// RUT chileno: se formatea mientras se escribe (12.345.678-9) y se valida el dígito verificador
const rutFormato=v=>{ v=String(v||"").replace(/[^0-9kK]/g,"").toUpperCase().slice(0,9); if(v.length<2) return v; return v.slice(0,-1).replace(/\B(?=(\d{3})+(?!\d))/g,".")+"-"+v.slice(-1); };
const rutValido=v=>{ v=String(v||"").replace(/[^0-9kK]/g,"").toUpperCase(); if(v.length<2) return false; const c=v.slice(0,-1),dv=v.slice(-1); let s=0,m=2;
  for(let i=c.length-1;i>=0;i--){ s+=parseInt(c[i])*m; m=m===7?2:m+1; } const r=11-(s%11); return dv===(r===11?"0":r===10?"K":String(r)); };
const emailValido=v=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v||"").trim());

// Firma con el dedo o el mouse; entrega la imagen (PNG) o "" si está vacía
function Firma({onChange}){
  const ref=useRef(null), dib=useRef(false), hay=useRef(false);
  useEffect(()=>{ const c=ref.current; const w=c.parentElement.clientWidth; c.width=w*2; c.height=320; c.style.width=w+"px"; c.style.height="160px";
    const x=c.getContext("2d"); x.scale(2,2); x.lineWidth=2.2; x.lineCap="round"; x.strokeStyle="#101828"; },[]);
  const pos=e=>{ const r=ref.current.getBoundingClientRect(); return [e.clientX-r.left,e.clientY-r.top]; };
  const down=e=>{ e.preventDefault(); ref.current.setPointerCapture(e.pointerId); dib.current=true; const x=ref.current.getContext("2d"); const [a,b]=pos(e); x.beginPath(); x.moveTo(a,b); };
  const move=e=>{ if(!dib.current) return; const x=ref.current.getContext("2d"); const [a,b]=pos(e); x.lineTo(a,b); x.stroke(); hay.current=true; };
  const up=()=>{ if(!dib.current) return; dib.current=false; if(hay.current) onChange(ref.current.toDataURL("image/png")); };
  const borrar=()=>{ const c=ref.current; c.getContext("2d").clearRect(0,0,c.width,c.height); hay.current=false; onChange(""); };
  return(<div>
    <div style={{border:"1.5px dashed #D0D5DD",borderRadius:8,background:"#F8F9FB",touchAction:"none"}}>
      <canvas ref={ref} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} style={{display:"block",cursor:"crosshair"}}/>
    </div>
    <div style={{display:"flex",justifyContent:"space-between",marginTop:4,fontSize:11,color:"#667085"}}><span>Firme aquí con el dedo o el mouse</span><button type="button" onClick={borrar} style={{background:"none",border:"none",color:"#475467",cursor:"pointer",fontSize:12}}>Borrar firma</button></div>
  </div>);
}

function ComprobantesView({showToast,mob,reqs,setReqs,session}){
  const [tab,setTab]=useState("recibo");
  const tabs=[{id:"recibo",label:"＋ Recibo"},{id:"recibos",label:"Recibos"},{id:"pago",label:"＋ Pago proveedor"},{id:"pagos",label:"Pagos"},{id:"controles",label:"Controles"}];
  return(<div>
    <Tabs tabs={tabs} active={tab} onChange={setTab}/>
    {tab==="recibo"&&<NuevoRecibo showToast={showToast} mob={mob} reqs={reqs} setReqs={setReqs} session={session} alGuardar={()=>setTab("recibos")}/>}
    {tab==="recibos"&&<ListaRecibos showToast={showToast}/>}
    {tab==="pago"&&<NuevoPago showToast={showToast} mob={mob} alGuardar={()=>setTab("pagos")}/>}
    {tab==="pagos"&&<ListaPagos showToast={showToast}/>}
    {tab==="controles"&&<ControlesView showToast={showToast} mob={mob}/>}
  </div>);
}

// Recibo conforme: datos desde el Registro de Copropietarios, N° de control del listado y cierre de la solicitud asociada
const TK={txt:"#101828",sub:"#475467",mute:"#667085",line:"#E4E7EC",soft:"#F8F9FB",pri:"#1E3A5F",priBg:"#EEF4FF",ok:"#067647",okBg:"#ECFDF3",warn:"#B54708",warnBg:"#FFFAEB",err:"#B42318",errBg:"#FEF3F2"};
const MOTIVOS_CTRL=[["nuevo","Nuevo"],["reposicion","Reposición"],["segundo","2° control"],["cambio","Cambio por falla"]];
const TIPOS_LLAVE=["Bodega","Puerta acceso patio","Mampara","Puerta acceso calle","Estacionamiento","Otra"];
const numDir=s=>(String(s||"").match(/\d{4}/)||[""])[0];
const mismaUnidad=(d1,p1,d2,p2)=>!!numDir(d1)&&numDir(d1)===numDir(d2)&&String(p1||"").trim().toUpperCase()===String(p2||"").trim().toUpperCase();
const PasoT=({n,t,d})=>(<div style={{display:"flex",alignItems:"center",gap:10,marginBottom:12}}>
  <span style={{width:26,height:26,borderRadius:99,background:TK.pri,color:"#fff",fontSize:13,fontWeight:700,display:"inline-flex",alignItems:"center",justifyContent:"center",flexShrink:0}}>{n}</span>
  <div><div style={{fontWeight:700,fontSize:15,color:TK.txt}}>{t}</div>{d&&<div style={{fontSize:12,color:TK.sub}}>{d}</div>}</div></div>);
function personasDe(r){
  if(!r) return [];
  const d=r.datos||{}, o=r.ocupante||{}, out=[];
  const add=(nombre,rut,email,rol)=>{ nombre=String(nombre||"").trim(); if(!nombre&&!email) return; if(out.some(p=>p.nombre.toLowerCase()===nombre.toLowerCase()&&nombre)) return; out.push({nombre,rut:String(rut||"").trim(),email:String(email||"").trim(),rol}); };
  add(d.res_nombre,d.res_rut,d.res_mail,/arrend/i.test(o.tipo||d.uso||"")?"Arrendatario":"Residente");
  add(o.nombre,o.rut,o.correo,"Ocupante");
  add(d.prop_nombre,d.prop_rut,d.prop_mail,"Propietario");
  (Array.isArray(r.contactos)?r.contactos:[]).forEach(c=>c&&add(c.nombre,c.rut,c.correo,c.rol||"Contacto"));
  return out;
}
function NuevoRecibo({showToast,mob,alGuardar,reqs,setReqs,session}){
  const hoy=new Date().toLocaleDateString("en-CA",{timeZone:"America/Santiago"});
  const vacio={tipo:"",nombre:"",rut:"",dir:"",depto:"",fecha:hoy,email:"",firma:"",motivo:"nuevo",ctrlN:"",devuelto:"",tipoLlave:"",cant:"1",sol:"",inc:""};
  const [f,setF]=useState(vacio), [err,setErr]=useState({}), [env,setEnv]=useState(false), [k,setK]=useState(0), [hecho,setHecho]=useState(null);
  const [reg,setReg]=useState(null), [listado,setListado]=useState(null), [sols,setSols]=useState([]), [anio,setAnio]=useState(new Date().getFullYear());
  useEffect(()=>{
    cpPost("coprop_listar").then(r=>{ if(r&&r.ok){ setReg(r.data||[]); if(r.anio) setAnio(Number(r.anio)); } else setReg([]); }).catch(()=>setReg([]));
    gasListar("Listado").then(l=>setListado(l.map(x=>({n:parseInt(x.n)||0,dir:x.dir||"",depto:x.depto||"",estado:x.estado||"Vigente",entrega:x.entrega||"—",fecha:x.fecha||"",notas:x.notas||""})).filter(x=>x.n>0))).catch(()=>setListado([]));
    gasListar("Controles").then(c=>setSols(c.filter(x=>x.id&&!["entregado","rechazado"].includes(x.estado)))).catch(()=>{});
  },[]);
  const set=(c,v)=>{ setF(p=>({...p,[c]:v})); setErr(e=>({...e,[c]:false})); };
  const ficha=reg&&f.dir&&f.depto?reg.find(r=>mismaUnidad(r.direccion,r.depto,f.dir,f.depto)):null;
  const alDia=ficha&&Number(ficha.anio)===anio&&["aprobado","pendiente_revision"].includes(ficha.estado);
  const personas=personasDe(ficha);
  const solsU=f.dir&&f.depto?sols.filter(s=>mismaUnidad(s.dir,s.depto,f.dir,f.depto)):[];
  const incsU=f.dir&&f.depto?(reqs||[]).filter(r=>r.category==="Control remoto"&&!["Cerrada","Rechazada"].includes(r.status)&&mismaUnidad(r.tower,r.unit,f.dir,f.depto)):[];
  const libres=(listado||[]).filter(c=>c.estado!=="Vigente"||!c.dir).map(c=>c.n).sort((a,b)=>a-b);
  const ocupado=f.ctrlN&&(listado||[]).find(c=>c.n==f.ctrlN&&c.estado==="Vigente"&&c.dir&&!mismaUnidad(c.dir,c.depto,f.dir,f.depto));
  const delaUnidad=(listado||[]).filter(c=>c.estado==="Vigente"&&mismaUnidad(c.dir,c.depto,f.dir,f.depto));
  const elegirUnidad=(c,v)=>setF(p=>({...p,[c]:v,sol:"",inc:"",nombre:"",rut:"",email:""}));
  const usarPersona=p=>{ setF(x=>({...x,nombre:p.nombre,rut:p.rut?rutFormato(p.rut):"",email:p.email})); setErr({}); };
  const guardar=async()=>{
    const e={}; ["tipo","nombre","rut","dir","depto","email"].forEach(c=>{ if(!String(f[c]).trim()) e[c]=true; });
    if(f.tipo==="llaves"&&!f.tipoLlave) e.tipoLlave=true;
    if(f.tipo==="control"&&!f.ctrlN) e.ctrlN=true;
    if(f.tipo==="control"&&f.motivo==="cambio"&&!f.devuelto) e.devuelto=true;
    if(f.rut&&!rutValido(f.rut)) e.rut=true;
    if(f.email&&!emailValido(f.email)) e.email=true;
    if(!f.firma) e.firma=true;
    setErr(e); if(Object.keys(e).length){ showToast(e.firma&&Object.keys(e).length===1?"Falta la firma del residente":"Completa los campos marcados","error"); return; }
    setEnv(true);
    const motivoTxt=(MOTIVOS_CTRL.find(m=>m[0]===f.motivo)||["",""])[1];
    try{
      const cant=parseInt(f.cant)||1;
      const j=await gasPost({tipo:"recibo",tipoRecibo:f.tipo,nombre:f.nombre.trim(),rut:f.rut.trim(),dir:f.dir,depto:f.depto,email:f.email.trim(),fecha:fechaLarga(f.fecha),
        numControl:f.tipo==="control"?"un":null,ctrlN:f.tipo==="control"?parseInt(f.ctrlN):null,motivo:f.tipo==="control"?motivoTxt:null,devuelto:f.motivo==="cambio"?parseInt(f.devuelto):null,solicitud:f.sol||f.inc||null,
        tipoLlave:f.tipo==="llaves"?f.tipoLlave+(cant>1?" ("+cant+" llaves)":""):null,firma:f.firma,creado:new Date().toLocaleString("es-CL"),registroAlDia:!!alDia});
      if(!j.ok) throw new Error(j.error||"Error");
      const res=j.resultado||{}, avisos=[];
      if(f.tipo==="control"&&listado){
        try{
          const [y,m,d]=f.fecha.split("-"), fc=d+"/"+m+"/"+y, n=parseInt(f.ctrlN);
          let nuevo=listado.some(c=>c.n===n)?listado.map(c=>c.n===n?{...c,dir:f.dir,depto:f.depto,estado:"Vigente",entrega:"Completada",fecha:fc,notas:motivoTxt+(f.sol?" · "+f.sol:"")}:c)
            :[...listado,{n,dir:f.dir,depto:f.depto,estado:"Vigente",entrega:"Completada",fecha:fc,notas:motivoTxt+(f.sol?" · "+f.sol:"")}];
          if(f.motivo==="cambio"&&f.devuelto) nuevo=nuevo.map(c=>c.n==f.devuelto?{...c,estado:"Bloqueado",notas:"Devuelto por falla "+fc+" (reemplazado por N° "+n+")"}:c);
          const g=await gasPost({accion:"guardar_listado",listado:nuevo}); if(!g.ok) throw new Error(g.error);
        }catch(ex){ avisos.push("No se pudo actualizar el listado de controles: "+ex.message); }
      }
      if(f.sol){ const s=sols.find(x=>x.id===f.sol);
        if(s) try{ const g=await gasPost({...s,tipo:"solicitud_ctrl",estado:"entregado",numCtrlNuevo:parseInt(f.ctrlN)||null,fechaEntrega:f.fecha,reciboUrl:res.pdfUrl||""}); if(!g.ok) throw new Error(g.error); }catch(ex){ avisos.push("No se pudo marcar "+f.sol+" como entregada: "+ex.message); } }
      if(f.inc&&setReqs){ const nota="Entregado con recibo conforme"+(f.ctrlN?" (control N° "+f.ctrlN+")":"")+(res.pdfUrl?": "+res.pdfUrl:"");
        setReqs(p=>p.map(x=>x.id===f.inc?cerrarReq(x,nota,session?.nombre||"Administración"):x)); }
      setHecho({pdfUrl:res.pdfUrl,email:f.email.trim(),nombre:f.nombre.trim(),depto:f.depto,dir:f.dir,fecha:f.fecha,tipo:f.tipo,avisos});
      showToast("Recibo guardado y enviado a "+f.email.trim(),"success");
      setF(vacio); setK(x=>x+1);
    }catch(ex){ showToast("No se pudo guardar: "+ex.message,"error"); }
    setEnv(false);
  };
  const reenviar=async()=>{ const h=hecho;
    try{ const j=await gasPost({tipo:"email_link",para:h.email,asunto:"Comunidad Edificio 12 Norte - Recibo Conforme Depto. "+h.depto+" (reenvío)",cuerpo:"Estimado/a "+h.nombre+",\n\nLe reenviamos su recibo conforme del departamento N° "+h.depto+", "+h.dir+".\n\nDescargue el PDF aquí:\n"+h.pdfUrl+"\n\nSaludos,\nComunidad Edificio 12 Norte de Viña del Mar"});
      if(!j.ok) throw new Error(j.error); showToast("Recibo reenviado a "+h.email,"success"); }catch(e){ showToast("No se pudo reenviar: "+e.message,"error"); } };
  const box={...card,maxWidth:760,padding:mob?14:20};
  if(hecho) return(<div style={box}>
    <div style={{textAlign:"center",padding:"8px 0 4px"}}><div style={{fontSize:40}}>✅</div>
      <div style={{fontWeight:700,fontSize:17,color:TK.txt,marginTop:4}}>Recibo guardado</div>
      <div style={{fontSize:13,color:TK.sub,marginTop:4}}>{hecho.tipo==="llaves"?"Entrega de llaves":"Entrega de control"} · {hecho.dir} depto {hecho.depto} · {hecho.nombre}</div>
      <div style={{...bdg(TK.ok,TK.okBg),marginTop:10}}>✉ Copia enviada a {hecho.email} (y a la administración)</div></div>
    {hecho.avisos.map((a,i)=><div key={i} style={{...alrt("warning"),marginTop:10}}>{a}</div>)}
    <div style={{display:"flex",gap:8,justifyContent:"center",flexWrap:"wrap",marginTop:16}}>
      {hecho.pdfUrl&&<a href={hecho.pdfUrl} target="_blank" rel="noreferrer" style={{...BP(),textDecoration:"none"}}>📄 Ver recibo</a>}
      {hecho.pdfUrl&&<button style={BS()} onClick={reenviar}>✉ Reenviar correo</button>}
      <button style={BS()} onClick={()=>setHecho(null)}>＋ Nuevo recibo</button>
      <button style={BS()} onClick={alGuardar}>Ver todos los recibos</button>
    </div>
  </div>);
  const st=c=>({...inp,...(err[c]?{borderColor:TK.err,background:TK.errBg}:{})});
  const ss=c=>({...sel,...(err[c]?{borderColor:TK.err,background:TK.errBg}:{})});
  const g2={display:"grid",gridTemplateColumns:mob?"1fr":"1fr 1fr",gap:12};
  const sep=<div style={{borderTop:"1px solid "+TK.line,margin:"18px 0"}}/>;
  const Opc=({v,ico,t,d})=>{ const on=f.tipo===v; return(<button type="button" onClick={()=>set("tipo",v)} style={{flex:1,padding:"14px 10px",borderRadius:12,cursor:"pointer",textAlign:"center",fontFamily:"inherit",border:"2px solid "+(on?TK.pri:err.tipo?TK.err:TK.line),background:on?TK.priBg:"#fff"}}>
    <div style={{fontSize:24}}>{ico}</div><div style={{fontWeight:700,fontSize:14,color:TK.txt,marginTop:4}}>{t}</div><div style={{fontSize:12,color:TK.sub}}>{d}</div></button>); };
  const chip=(on,txt,onClick,key)=><button key={key} type="button" onClick={onClick} style={{padding:"7px 12px",borderRadius:99,cursor:"pointer",fontFamily:"inherit",fontSize:13,border:"1.5px solid "+(on?TK.pri:TK.line),background:on?TK.priBg:"#fff",color:TK.txt,fontWeight:on?600:500}}>{txt}</button>;
  const resumen=f.tipo&&f.nombre&&f.dir&&f.depto?(f.tipo==="control"
    ?"Entregas "+(f.ctrlN?"el control N° "+f.ctrlN:"un control remoto")+" ("+((MOTIVOS_CTRL.find(m=>m[0]===f.motivo)||["",""])[1]).toLowerCase()+(f.motivo==="cambio"&&f.devuelto?", se devuelve el N° "+f.devuelto:"")+") a "+f.nombre+", "+f.dir+" depto "+f.depto+"."
    :"Entregas "+(parseInt(f.cant)>1?f.cant+" llaves":"1 llave")+(f.tipoLlave?" de "+f.tipoLlave.toLowerCase():"")+" a "+f.nombre+", "+f.dir+" depto "+f.depto+"."):"";
  return(<div style={box}>
    <div style={{fontWeight:700,fontSize:18,color:TK.txt}}>Nuevo recibo conforme</div>
    <div style={{fontSize:13,color:TK.sub,marginBottom:18}}>Al guardar se genera el PDF en Drive y se le envía una copia al residente por correo.</div>
    <PasoT n={1} t="¿Qué se entrega?"/>
    <div style={{display:"flex",gap:10}}><Opc v="control" ico="📡" t="Control remoto" d="Acceso vehicular"/><Opc v="llaves" ico="🔑" t="Llaves" d="Bodega, accesos, etc."/></div>
    {sep}
    <PasoT n={2} t="Unidad y persona que recibe" d="Elige la unidad: los datos se completan desde el Registro de Copropietarios."/>
    <div style={g2}>
      <div><label style={lbl}>Dirección *</label><select style={ss("dir")} value={f.dir} onChange={e=>elegirUnidad("dir",e.target.value)}><option value="">Seleccione…</option>{DIRECCIONES_ED.map(d=><option key={d}>{d}</option>)}</select></div>
      <div><label style={lbl}>Departamento *</label><select style={ss("depto")} value={f.depto} onChange={e=>elegirUnidad("depto",e.target.value)}><option value="">Seleccione…</option>{DEPTOS_ED.map(d=><option key={d}>{d}</option>)}</select></div>
    </div>
    {f.dir&&f.depto&&reg&&(<div style={{marginTop:12}}>
      {!ficha?<div style={alrt("warning")}>Esta unidad no tiene ficha en el Registro de Copropietarios. Puedes hacer la entrega igual; escribe los datos a mano.</div>
        :!alDia?<div style={alrt("warning")}>El registro de esta unidad no está al día ({anio}). Puedes hacer la entrega igual; quedará anotado en el recibo.</div>
        :<div style={{...bdg(TK.ok,TK.okBg),marginBottom:10}}>✓ Registro {anio} al día</div>}
      {personas.length>0&&<div><div style={{fontSize:12,color:TK.sub,marginBottom:6}}>¿Quién recibe?</div><div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
        {personas.map((p,i)=>chip(f.nombre===p.nombre,p.nombre+" · "+p.rol,()=>usarPersona(p),i))}</div></div>}
    </div>)}
    {f.dir&&f.depto&&!reg&&<div style={{fontSize:12,color:TK.mute,marginTop:8}}>Buscando en el Registro…</div>}
    <div style={{...g2,marginTop:12}}>
      <div><label style={lbl}>Nombre completo *</label><input style={st("nombre")} value={f.nombre} onChange={e=>set("nombre",e.target.value)} placeholder="Ej: Juan Pérez González"/></div>
      <div><label style={lbl}>RUT / Cédula *</label><input style={st("rut")} value={f.rut} onChange={e=>set("rut",rutFormato(e.target.value))} placeholder="Ej: 12.345.678-9"/>{err.rut&&f.rut&&<div style={{fontSize:11,color:TK.err,marginTop:2}}>RUT no válido</div>}</div>
      <div style={{gridColumn:"1/-1"}}><label style={lbl}>Correo * <span style={{fontWeight:400,color:TK.mute}}>(recibe su copia en PDF)</span></label><input type="email" style={st("email")} value={f.email} onChange={e=>set("email",e.target.value)} placeholder="residente@correo.com"/></div>
    </div>
    {f.tipo&&<>{sep}
    <PasoT n={3} t={f.tipo==="control"?"Detalle del control":"Detalle de las llaves"}/>
    {f.tipo==="control"?(<>
      <label style={lbl}>Motivo</label>
      <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:12}}>{MOTIVOS_CTRL.map(([v,t])=>chip(f.motivo===v,t,()=>set("motivo",v),v))}</div>
      <div style={g2}>
        <div><label style={lbl}>N° de control entregado *</label><input type="number" inputMode="numeric" list="ctrl-libres" style={st("ctrlN")} value={f.ctrlN} onChange={e=>set("ctrlN",e.target.value)} placeholder={libres.length?"Libres: "+libres.slice(0,6).join(", ")+(libres.length>6?"…":""):"Ej: 125"}/>
          <datalist id="ctrl-libres">{libres.map(n=><option key={n} value={n}/>)}</datalist></div>
        {f.motivo==="cambio"&&<div><label style={lbl}>N° de control devuelto *</label><select style={ss("devuelto")} value={f.devuelto} onChange={e=>set("devuelto",e.target.value)}><option value="">{delaUnidad.length?"Seleccione…":"La unidad no tiene controles vigentes"}</option>{delaUnidad.map(c=><option key={c.n} value={c.n}>N° {c.n}</option>)}</select></div>}
        <div><label style={lbl}>Fecha</label><input type="date" style={inp} value={f.fecha} onChange={e=>set("fecha",e.target.value)}/></div>
      </div>
      {ocupado&&<div style={{...alrt("warning"),marginTop:10}}>El N° {f.ctrlN} figura vigente para {ocupado.dir} {ocupado.depto}. Si continúas, se reasigna a esta unidad.</div>}
      {delaUnidad.length>0&&<div style={{fontSize:12,color:TK.sub,marginTop:8}}>Controles vigentes de la unidad: {delaUnidad.map(c=>"N° "+c.n).join(", ")}</div>}
      {(solsU.length>0||incsU.length>0)&&<div style={{marginTop:12,padding:12,borderRadius:10,background:TK.soft,border:"1px solid "+TK.line}}>
        <div style={{fontSize:13,fontWeight:600,color:TK.txt,marginBottom:6}}>Solicitudes abiertas de esta unidad</div>
        <div style={{fontSize:12,color:TK.sub,marginBottom:8}}>Marca la que corresponde: al guardar quedará como entregada, con el recibo adjunto.</div>
        <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
          {solsU.map(s=>chip(f.sol===s.id,s.id+" · "+tipoSolTxt(s)+" · "+((ESTADOS_SOL[s.estado]||["",s.estado])[1]),()=>set("sol",f.sol===s.id?"":s.id),s.id))}
          {incsU.map(r=>chip(f.inc===r.id,"Incidencia "+r.code+" · "+(r.subcategory||"Control"),()=>set("inc",f.inc===r.id?"":r.id),r.id))}
        </div></div>}
    </>):(
      <div style={g2}>
        <div><label style={lbl}>Tipo de llave *</label><select style={ss("tipoLlave")} value={f.tipoLlave} onChange={e=>set("tipoLlave",e.target.value)}><option value="">Seleccione…</option>{TIPOS_LLAVE.map(t=><option key={t}>{t}</option>)}</select></div>
        <div><label style={lbl}>Cantidad</label><select style={sel} value={f.cant} onChange={e=>set("cant",e.target.value)}>{["1","2","3","4","5"].map(n=><option key={n}>{n}</option>)}</select></div>
        <div><label style={lbl}>Fecha</label><input type="date" style={inp} value={f.fecha} onChange={e=>set("fecha",e.target.value)}/></div>
      </div>)}
    </>}
    {sep}
    <PasoT n={f.tipo?4:3} t="Firma del residente" d="Que el residente revise el resumen antes de firmar."/>
    {resumen&&<div style={{padding:"12px 14px",borderRadius:10,background:TK.priBg,border:"1px solid #C7D7FE",color:TK.txt,fontSize:14,marginBottom:12}}>📋 {resumen}</div>}
    <div style={err.firma?{outline:"2px solid "+TK.err,borderRadius:10}:null}><Firma key={k} onChange={v=>set("firma",v)}/></div>
    <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:16,flexWrap:"wrap"}}>
      <button style={BS()} onClick={()=>{setF(vacio);setErr({});setK(x=>x+1);}}>Limpiar</button>
      <button style={BP()} disabled={env} onClick={guardar}>{env?"Guardando…":"Guardar recibo"}</button>
    </div>
  </div>);
}

const fmtPesos=n=>"$"+Number(n||0).toLocaleString("es-CL");
const CONCEPTOS_PAGO=["Mantención","Reparación","Aseo","Jardinería","Seguridad","Citofonía","Electricidad","Gasfitería","Pintura","Otro"];

function NuevoPago({showToast,mob,alGuardar}){
  const hoy=hoyISO();
  const vacio={nombre:"",rut:"",giro:"",email:"",banco:"",fecha:hoy,periodo:"",concepto:"",desc:"",factura:"",cotizacion:"",neto:"",descuento:"",forma:"Transferencia Bancaria",operacion:"",obs:"",firma:""};
  const [f,setF]=useState(vacio), [err,setErr]=useState({}), [env,setEnv]=useState(false), [k,setK]=useState(0), [prev,setPrev]=useState([]);
  useEffect(()=>{ gasListar("Pagos").then(setPrev).catch(()=>{}); },[]);
  const set=(c,v)=>{ setF(p=>({...p,[c]:v})); setErr(e=>({...e,[c]:false})); };
  // Proveedores ya usados: al elegir uno se completan sus datos
  const provs=[...new Map(prev.filter(p=>p.nombre).map(p=>[p.nombre.trim().toLowerCase(),p])).values()];
  const elegirNombre=v=>{ set("nombre",v); const p=provs.find(x=>x.nombre.trim().toLowerCase()===v.trim().toLowerCase());
    if(p) setF(x=>({...x,nombre:v,rut:x.rut||p.rut||"",email:x.email||(p.email&&p.email!=="—"?p.email:""),concepto:x.concepto||p.concepto||""})); };
  const neto=parseFloat(f.neto)||0, desc=parseFloat(f.descuento)||0, iva=Math.round(neto*0.19), total=neto+iva-desc;
  const siguiente=()=>{ const n=prev.map(p=>parseInt(String(p.numero||"").replace(/\D/g,""))||0); return "CP-"+String((n.length?Math.max(...n):0)+1).padStart(4,"0"); };
  const guardar=async()=>{
    const e={}; ["nombre","rut","concepto","desc"].forEach(c=>{ if(!String(f[c]).trim()) e[c]=true; });
    if(!neto) e.neto=true;
    if(f.rut&&!rutValido(f.rut)) e.rut=true;
    if(f.email&&!emailValido(f.email)) e.email=true;
    if(!f.firma) e.firma=true;
    setErr(e); if(Object.keys(e).length){ showToast(e.firma&&Object.keys(e).length===1?"Falta la firma de quien autoriza":"Completa los campos marcados","error"); return; }
    setEnv(true);
    try{
      let actual=prev; try{ actual=await gasListar("Pagos"); setPrev(actual); }catch{}
      const n=actual.map(p=>parseInt(String(p.numero||"").replace(/\D/g,""))||0);
      const numero="CP-"+String((n.length?Math.max(...n):0)+1).padStart(4,"0");
      const t=x=>String(x||"").trim();
      const j=await gasPost({tipo:"pago",id:Date.now(),numero,nombre:t(f.nombre),rut:t(f.rut),giro:t(f.giro),email:t(f.email),banco:t(f.banco),fecha:fechaLarga(f.fecha),periodo:t(f.periodo),
        concepto:f.concepto,desc:t(f.desc),factura:t(f.factura),cotizacion:t(f.cotizacion),neto,iva,descuento:desc,total,forma:f.forma,operacion:t(f.operacion),obs:t(f.obs),firma:f.firma,creado:new Date().toLocaleString("es-CL")});
      if(!j.ok) throw new Error(j.error||"Error");
      showToast(numero+" guardado"+(f.email?" y enviado al proveedor":""),"success");
      setF(vacio); setK(x=>x+1); alGuardar();
    }catch(ex){ showToast("No se pudo guardar: "+ex.message,"error"); }
    setEnv(false);
  };
  const st=c=>({...inp,...(err[c]?{borderColor:"#ef4444",background:"#fef2f2"}:{})});
  const g2={display:"grid",gridTemplateColumns:mob?"1fr":"1fr 1fr",gap:10};
  const full={gridColumn:"1/-1"};
  const sec=t=><div style={{fontSize:11,fontWeight:700,color:"#475467",textTransform:"uppercase",letterSpacing:".05em",margin:"16px 0 8px",borderBottom:"1px solid #E4E7EC",paddingBottom:4}}>{t}</div>;
  return(<div style={{...card,maxWidth:760,padding:16}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"baseline",gap:8}}>
      <div style={{fontWeight:700,fontSize:15}}>Comprobante de pago a proveedor</div>
      <div style={{fontSize:12,color:"#1E3A5F",fontWeight:700}}>{siguiente()}</div>
    </div>
    <div style={{fontSize:12,color:"#475467"}}>Al guardar se genera el PDF en Drive y, si pones el correo, se le envía al proveedor.</div>
    {sec("Proveedor")}
    <div style={g2}>
      <div style={full}><label style={lbl}>Razón social / nombre *</label><input list="provs-pago" style={st("nombre")} value={f.nombre} onChange={e=>elegirNombre(e.target.value)} placeholder="Ej: Servicios Técnicos Ltda."/>
        <datalist id="provs-pago">{provs.map(p=><option key={p.nombre} value={p.nombre}/>)}</datalist></div>
      <div><label style={lbl}>RUT *</label><input style={st("rut")} value={f.rut} onChange={e=>set("rut",rutFormato(e.target.value))} placeholder="Ej: 76.123.456-7"/>{err.rut&&f.rut&&<div style={{fontSize:11,color:"#D92D20",marginTop:2}}>RUT no válido</div>}</div>
      <div><label style={lbl}>Giro</label><input style={inp} value={f.giro} onChange={e=>set("giro",e.target.value)} placeholder="Ej: Servicios de mantención"/></div>
      <div><label style={lbl}>Correo</label><input type="email" style={st("email")} value={f.email} onChange={e=>set("email",e.target.value)} placeholder="proveedor@correo.com"/></div>
      <div><label style={lbl}>Cuenta bancaria</label><input style={inp} value={f.banco} onChange={e=>set("banco",e.target.value)} placeholder="Ej: Banco Estado — Cta Cte"/></div>
    </div>
    {sec("Detalle")}
    <div style={g2}>
      <div><label style={lbl}>Fecha de pago</label><input type="date" style={inp} value={f.fecha} onChange={e=>set("fecha",e.target.value)}/></div>
      <div><label style={lbl}>Período</label><input style={inp} value={f.periodo} onChange={e=>set("periodo",e.target.value)} placeholder="Ej: Noviembre 2026"/></div>
      <div style={full}><label style={lbl}>Concepto *</label><select style={{...sel,...(err.concepto?{borderColor:"#ef4444",background:"#fef2f2"}:{})}} value={f.concepto} onChange={e=>set("concepto",e.target.value)}><option value="">Seleccione…</option>{CONCEPTOS_PAGO.map(c=><option key={c}>{c}</option>)}</select></div>
      <div style={full}><label style={lbl}>Descripción del servicio *</label><textarea rows={2} style={{...st("desc"),resize:"vertical"}} value={f.desc} onChange={e=>set("desc",e.target.value)} placeholder="Detalla el servicio prestado…"/></div>
      <div><label style={lbl}>N° factura / boleta</label><input style={inp} value={f.factura} onChange={e=>set("factura",e.target.value)}/></div>
      <div><label style={lbl}>N° cotización</label><input style={inp} value={f.cotizacion} onChange={e=>set("cotizacion",e.target.value)}/></div>
    </div>
    {sec("Montos")}
    <div style={g2}>
      <div><label style={lbl}>Monto neto ($) *</label><input type="number" inputMode="numeric" style={st("neto")} value={f.neto} onChange={e=>set("neto",e.target.value)} placeholder="0"/></div>
      <div><label style={lbl}>Descuento ($)</label><input type="number" inputMode="numeric" style={inp} value={f.descuento} onChange={e=>set("descuento",e.target.value)} placeholder="0"/></div>
    </div>
    <div style={{display:"flex",gap:16,flexWrap:"wrap",background:"#eff6ff",border:"1px solid #bfdbfe",borderRadius:8,padding:"10px 14px",marginTop:10,fontSize:13}}>
      <span>Neto <b>{fmtPesos(neto)}</b></span><span>IVA 19% <b>{fmtPesos(iva)}</b></span>{desc?<span>Descuento <b>-{fmtPesos(desc)}</b></span>:null}
      <span style={{marginLeft:"auto",color:"#1E3A5F",fontWeight:800,fontSize:15}}>Total {fmtPesos(total)}</span>
    </div>
    {sec("Forma de pago")}
    <div style={g2}>
      <div><label style={lbl}>Forma de pago</label><select style={sel} value={f.forma} onChange={e=>set("forma",e.target.value)}>{["Transferencia Bancaria","Efectivo","Cheque"].map(x=><option key={x}>{x}</option>)}</select></div>
      <div><label style={lbl}>N° operación / referencia</label><input style={inp} value={f.operacion} onChange={e=>set("operacion",e.target.value)}/></div>
      <div style={full}><label style={lbl}>Observaciones</label><textarea rows={2} style={{...inp,resize:"vertical"}} value={f.obs} onChange={e=>set("obs",e.target.value)}/></div>
    </div>
    <div style={{marginTop:12}}><label style={{...lbl,color:err.firma?"#ef4444":lbl.color}}>Firma de quien autoriza el pago *</label><Firma key={k} onChange={v=>set("firma",v)}/></div>
    <div style={{display:"flex",justifyContent:"flex-end",gap:8,marginTop:14}}>
      <button style={BS(true)} onClick={()=>{setF(vacio);setErr({});setK(x=>x+1);}}>Limpiar</button>
      <button style={BP(true)} disabled={env} onClick={guardar}>{env?"Guardando…":"Guardar comprobante"}</button>
    </div>
  </div>);
}

function ListaPagos({showToast}){
  const [lista,setLista]=useState(null), [err,setErr]=useState(""), [q,setQ]=useState(""), [ver,setVer]=useState(null), [reenv,setReenv]=useState(null);
  const reenviar=async()=>{ const p=reenv.r, para=reenv.para.trim();
    if(!emailValido(para)){ showToast("Correo no válido","error"); return; }
    setReenv(x=>({...x,env:true}));
    try{ const j=await gasPost({tipo:"email_link",para,asunto:(p.numero||"")+" - Comprobante de Pago - "+(p.concepto||"")+" (reenvío)",
        cuerpo:"Estimado/a "+p.nombre+",\n\nLe reenviamos el comprobante de pago "+(p.numero||"")+" por "+(p.concepto||"")+".\n\nTOTAL PAGADO: "+fmtPesos(p.total)+"\n\nDocumento PDF:\n"+p.pdfUrl+"\n\nSaludos,\nComunidad Edificio 12 Norte de Viña del Mar"});
      if(!j.ok) throw new Error(j.error); showToast("Comprobante reenviado a "+para,"success"); setReenv(null);
    }catch(e){ showToast("No se pudo reenviar: "+e.message,"error"); setReenv(x=>x&&({...x,env:false})); } };
  const cargar=async()=>{ setErr(""); try{ const d=await gasListar("Pagos"); setLista([...d].sort((a,b)=>String(b.id).localeCompare(String(a.id)))); }catch(e){ setErr(e.message); setLista([]); } };
  useEffect(()=>{ cargar(); },[]);
  const borrar=async p=>{ if(!await confirmar("¿Eliminar el comprobante "+(p.numero||"")+" de "+p.nombre+"?")) return;
    try{ const j=await gasPost({accion:"borrar",hoja:"Pagos",id:p.id}); if(!j.ok) throw new Error(j.error); showToast("Comprobante eliminado","success"); cargar(); }catch(e){ showToast("No se pudo eliminar: "+e.message,"error"); } };
  if(lista===null) return <div style={{...card,color:"#475467"}}>Cargando pagos…</div>;
  const t=q.trim().toLowerCase();
  const vis=lista.filter(p=>!t||[p.numero,p.nombre,p.rut,p.concepto,p.periodo].join(" ").toLowerCase().includes(t));
  const suma=vis.reduce((a,p)=>a+(Number(p.total)||0),0);
  return(<div>
    {err&&<div style={alrt("error")}>{err}</div>}
    <div style={{display:"flex",gap:8,marginBottom:10,alignItems:"center",flexWrap:"wrap"}}>
      <input style={{...inp,maxWidth:320}} value={q} onChange={e=>setQ(e.target.value)} placeholder="Buscar proveedor, N°, concepto o período…"/>
      <span style={{fontSize:12,color:"#475467"}}>{vis.length} de {lista.length} · total {fmtPesos(suma)}</span>
    </div>
    {!vis.length?<div style={{...card,color:"#475467",textAlign:"center"}}>No hay comprobantes de pago.</div>:
    <div style={{...card,padding:0,overflow:"hidden"}}>
      {vis.map((p,i)=>(<div key={p.id} onClick={e=>{ if(!e.target.closest("button,a")) setVer(p); }} style={{display:"flex",alignItems:"center",gap:12,padding:"10px 14px",borderTop:i?"1px solid #EEF0F3":"none",cursor:"pointer"}}>
        <span style={{fontSize:11,fontWeight:700,color:"#1E3A5F",minWidth:58}}>{p.numero||"—"}</span>
        <div style={{flex:1,minWidth:0}}><div style={{fontWeight:600,fontSize:13}}>{p.nombre}</div>
          <div style={{fontSize:12,color:"#475467"}}>{p.concepto} · {fmtPesos(p.total)} · {p.fecha}{p.forma?" · "+p.forma:""}</div></div>
        {p.pdfUrl&&p.pdfUrl!=="—"&&<a href={p.pdfUrl} target="_blank" rel="noreferrer" style={{...BS(true),textDecoration:"none"}}>PDF</a>}
        <button style={BD(true)} onClick={()=>borrar(p)}>Eliminar</button>
      </div>))}
    </div>}
    {ver&&<FichaDoc titulo={"Pago "+(ver.numero||"")+" — "+ver.nombre} r={ver} onClose={()=>setVer(null)} pie={<>
      {ver.pdfUrl&&ver.pdfUrl!=="—"&&<a href={ver.pdfUrl} target="_blank" rel="noreferrer" style={{...BS(true),textDecoration:"none"}}>Ver PDF</a>}
      {ver.pdfUrl&&ver.pdfUrl!=="—"&&<button style={BP(true)} onClick={()=>{setReenv({r:ver,para:ver.email&&ver.email!=="—"?ver.email:""});setVer(null);}}>✉ Reenviar</button>}</>}/>}
    {reenv&&<Ventana titulo={"Reenviar comprobante — "+reenv.r.nombre} onClose={()=>setReenv(null)} pie={<><button style={BS(true)} onClick={()=>setReenv(null)}>Cancelar</button><button style={BP(true)} disabled={reenv.env} onClick={reenviar}>{reenv.env?"Enviando…":"Reenviar"}</button></>}>
      <label style={lbl}>Enviar a</label><input type="email" style={inp} value={reenv.para} onChange={e=>setReenv(x=>({...x,para:e.target.value}))} placeholder="proveedor@correo.com" autoFocus/>
      <div style={{fontSize:11,color:"#667085",marginTop:6}}>Va con copia a la administración.</div>
    </Ventana>}
  </div>);
}

// ── Controles remotos: listado, solicitudes de residentes y envío de link ──
const ESTADOS_SOL={link_enviado:["📨","Link enviado","#475467"],datos_enviados:["📋","Datos recibidos","#475467"],declaracion:["📝","Declaración firmada","#475467"],pago_pendiente:["💳","Esperando pago","#b45309"],
  pendiente:["⏳","Comprobante por revisar","#D92D20"],aprobado:["✅","Aprobada — preparar control","#2563eb"],listo:["📦","Listo para retiro","#059669"],entregado:["🎉","Entregado","#059669"],rechazado:["✗","Rechazada","#667085"]};
const tipoSolTxt=s=>(s.tipoSol||s.tipo)==="segundo"?"➕ 2° control":"🚨 Pérdida / falla";
function Ventana({titulo,onClose,children,pie,ancho=560,completo=false,enLinea=false}){
  const chico=completo||(typeof window!=="undefined"&&window.innerWidth<700&&ancho>560);
  useEffect(()=>{ if(enLinea) try{ window.scrollTo({top:0}); }catch(_){ /* sin scroll */ } },[enLinea]);
  useEffect(()=>{ const k=e=>{ if(e.key==="Escape") onClose(); }; window.addEventListener("keydown",k); return ()=>window.removeEventListener("keydown",k); },[onClose]);
  if(enLinea) return(<div style={{background:"#fff",border:"1px solid #E4E7EC",borderRadius:14,boxShadow:"0 1px 3px rgba(16,24,40,.06)",display:"flex",flexDirection:"column"}}>
    <div style={{padding:"12px 18px",borderBottom:"1px solid #E4E7EC",display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
      <button onClick={onClose} style={{background:"#fff",border:"1px solid #D0D5DD",borderRadius:10,minHeight:40,padding:"0 14px",fontSize:14,fontWeight:600,color:"#344054",cursor:"pointer"}}>← Volver al listado</button>
      <b style={{flex:1,fontSize:18,color:"#101828",minWidth:180}}>{titulo}</b></div>
    <div style={{padding:"16px 18px",fontSize:14}}>{children}</div>
    {pie&&<div style={{position:"sticky",bottom:0,background:"#fff",padding:"10px 18px",borderTop:"1px solid #E4E7EC",borderRadius:"0 0 14px 14px",display:"flex",justifyContent:"flex-end",gap:8,flexWrap:"wrap",boxShadow:"0 -4px 12px rgba(16,24,40,.06)"}}>{pie}</div>}
  </div>);
  return(<div onClick={onClose} style={{position:"fixed",inset:0,background:"rgba(15,23,42,.45)",zIndex:300,display:"flex",alignItems:"center",justifyContent:"center",padding:chico?0:12}}>
    <div onClick={e=>e.stopPropagation()} style={{background:"#fff",borderRadius:chico?0:14,width:"100%",maxWidth:chico?"100%":ancho,height:chico?"100%":"auto",maxHeight:chico?"100%":"94vh",display:"flex",flexDirection:"column",boxShadow:"0 20px 40px rgba(16,24,40,.25)"}}>
      <div style={{padding:ancho>560?"14px 20px":"12px 16px",borderBottom:"1px solid #E4E7EC",display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}>{completo&&<button onClick={onClose} style={{background:"#fff",border:"1px solid #D0D5DD",borderRadius:10,minHeight:40,padding:"0 14px",fontSize:14,fontWeight:600,color:"#344054",cursor:"pointer",flexShrink:0}}>← Volver</button>}<b style={{flex:1,fontSize:ancho>560?18:14,color:"#101828"}}>{titulo}</b><button onClick={onClose} aria-label="Cerrar" style={{background:"none",border:"none",fontSize:20,cursor:"pointer",color:"#475467",minWidth:40,minHeight:40}}>✕</button></div>
      <div style={{padding:ancho>560?"16px 20px":16,overflowY:"auto",flex:1,fontSize:ancho>560?14:undefined}}><div style={completo?{maxWidth:1100,margin:"0 auto"}:undefined}>{children}</div></div>
      {pie&&<div style={{padding:"10px 16px",borderTop:"1px solid #E4E7EC",display:"flex",justifyContent:"flex-end",gap:8,flexWrap:"wrap"}}>{pie}</div>}
    </div>
  </div>);
}

function ControlesView({showToast,mob}){
  const [sub,setSub]=useState("solicitudes");
  const [listado,setListado]=useState(null), [sols,setSols]=useState(null), [err,setErr]=useState("");
  const cargar=async()=>{ setErr("");
    try{ const [l,c]=await Promise.all([gasListar("Listado"),gasListar("Controles")]);
      setListado(l.map(x=>({n:parseInt(x.n)||0,dir:x.dir||"",depto:x.depto||"",estado:x.estado||"Vigente",entrega:x.entrega||"—",fecha:x.fecha||"",notas:x.notas||""})).filter(x=>x.n>0).sort((a,b)=>a.n-b.n));
      setSols(c.filter(x=>x.id&&(x.nombre||x.email)).sort((a,b)=>String(b.id).localeCompare(String(a.id))));
    }catch(e){ setErr(e.message); setListado(x=>x||[]); setSols(x=>x||[]); } };
  useEffect(()=>{ cargar(); },[]);
  // Guarda el listado completo en Drive (nunca uno vacío, para no borrar el registro por error)
  const guardarListado=async nuevo=>{ if(!nuevo.length) throw new Error("Listado vacío"); const j=await gasPost({accion:"guardar_listado",listado:nuevo}); if(!j.ok) throw new Error(j.error); setListado([...nuevo].sort((a,b)=>a.n-b.n)); };
  const cambiarEstado=async(s,estado,extra={})=>{ const nuevo={...s,...extra,tipo:"solicitud_ctrl",estado}; const j=await gasPost(nuevo); if(!j.ok) throw new Error(j.error); setSols(l=>l.map(x=>x.id===s.id?nuevo:x)); return nuevo; };
  const porRevisar=(sols||[]).filter(s=>s.estado==="pendiente").length;
  const subs=[{id:"solicitudes",label:"Solicitudes"+(porRevisar?" ("+porRevisar+")":"")},{id:"listado",label:"Listado de controles"},{id:"enviar",label:"Enviar link"}];
  if(listado===null||sols===null) return <div style={{...card,color:"#475467"}}>Cargando controles…</div>;
  const ext=listado.filter(c=>c.dir!=="Administración");
  const stat=(v,t,c)=><div style={{...card,padding:"10px 12px",textAlign:"center",margin:0}}><div style={{fontSize:22,fontWeight:800,color:c}}>{v}</div><div style={{fontSize:11,color:"#475467"}}>{t}</div></div>;
  return(<div>
    {err&&<div style={alrt("error")}>{err}</div>}
    <div style={{display:"grid",gridTemplateColumns:mob?"1fr 1fr":"repeat(4,1fr)",gap:8,marginBottom:12}}>
      {stat(ext.length,"Controles","#1E3A5F")}{stat(ext.filter(c=>c.estado==="Vigente").length,"Vigentes","#059669")}{stat(listado.filter(c=>c.estado==="Bloqueado").length,"Bloqueados","#D92D20")}{stat(porRevisar,"Pagos por revisar","#b45309")}
    </div>
    <div style={{display:"flex",gap:6,marginBottom:12,flexWrap:"wrap"}}>
      {subs.map(t=><button key={t.id} onClick={()=>setSub(t.id)} style={{padding:"6px 12px",borderRadius:16,fontSize:12,fontWeight:600,cursor:"pointer",border:"1px solid "+(sub===t.id?"#1E3A5F":"#E4E7EC"),background:sub===t.id?"#1E3A5F":"#fff",color:sub===t.id?"#fff":"#344054"}}>{t.label}</button>)}
      <button onClick={cargar} style={{...BS(true),marginLeft:"auto"}}>↻ Actualizar</button>
    </div>
    {sub==="solicitudes"&&<SolicitudesCtrl sols={sols} setSols={setSols} listado={listado} guardarListado={guardarListado} cambiarEstado={cambiarEstado} showToast={showToast} mob={mob}/>}
    {sub==="listado"&&<ListadoCtrl listado={listado} guardarListado={guardarListado} showToast={showToast} mob={mob}/>}
    {sub==="enviar"&&<EnviarLinkCtrl sols={sols} showToast={showToast} alEnviar={()=>{cargar();setSub("solicitudes");}}/>}
  </div>);
}

function SolicitudesCtrl({sols,setSols,listado,guardarListado,cambiarEstado,showToast,mob}){
  const [fil,setFil]=useState("activas"), [ver,setVer]=useState(null), [ent,setEnt]=useState(null), [ocup,setOcup]=useState(false);
  const activas=s=>!["entregado","rechazado"].includes(s.estado);
  const vis=sols.filter(s=>fil==="todas"||(fil==="activas"?activas(s):fil==="revisar"?s.estado==="pendiente":s.estado===fil));
  const accion=async(fn,msg)=>{ setOcup(true); try{ await fn(); showToast(msg,"success"); setVer(null); }catch(e){ showToast("Error: "+e.message,"error"); } setOcup(false); };
  const aprobar=s=>accion(async()=>{ await cambiarEstado(s,"aprobado");
    if((s.tipoSol||s.tipo)==="perdida"&&s.ctrlN){ const n=listado.map(c=>c.n==s.ctrlN?{...c,estado:"Bloqueado",notas:(c.notas?c.notas+" · ":"")+"Bloqueado por "+s.id}:c); await guardarListado(n); }
  },"Aprobada — se avisó al residente por correo");
  const rechazar=async s=>{ if(await confirmar("¿Rechazar la solicitud "+s.id+"?")) accion(()=>cambiarEstado(s,"rechazado"),"Solicitud rechazada"); };
  const listo=s=>accion(()=>cambiarEstado(s,"listo"),"Marcada lista — se avisó al residente para retirar");
  const borrar=async s=>{ if(await confirmar("¿Eliminar la solicitud "+s.id+"? No se puede deshacer.")) accion(async()=>{ const j=await gasPost({accion:"borrar",hoja:"Controles",id:s.id}); if(!j.ok) throw new Error(j.error); setSols(l=>l.filter(x=>x.id!==s.id)); },"Solicitud eliminada"); };
  const filtros=[["activas","En curso"],["revisar","Por revisar"],["aprobado","Aprobadas"],["listo","Listas"],["entregado","Entregadas"],["todas","Todas"]];
  const fila=(k,v)=>v?<div style={{display:"flex",gap:8,fontSize:13,padding:"5px 0",borderBottom:"1px solid #EEF0F3"}}><span style={{color:"#475467",minWidth:120}}>{k}</span><span style={{fontWeight:500}}>{v}</span></div>:null;
  return(<div>
    <div style={{display:"flex",gap:6,marginBottom:10,flexWrap:"wrap"}}>{filtros.map(([k,t])=><button key={k} onClick={()=>setFil(k)} style={{...BS(true),...(fil===k?{background:"#eff6ff",borderColor:"#93c5fd",color:"#1E3A5F"}:{})}}>{t}</button>)}</div>
    {!vis.length?<div style={{...card,color:"#475467",textAlign:"center"}}>No hay solicitudes en esta vista.</div>:
    <div style={{...card,padding:0,overflow:"hidden"}}>
      {vis.map((s,i)=>{ const [ic,tx,co]=ESTADOS_SOL[s.estado]||["❓",s.estado||"—","#475467"];
        return(<div key={s.id} style={{display:"flex",alignItems:"center",gap:10,padding:"10px 14px",borderTop:i?"1px solid #EEF0F3":"none",flexWrap:mob?"wrap":"nowrap"}}>
          <span style={{fontSize:11,fontWeight:700,color:"#1E3A5F",background:"#eff6ff",borderRadius:6,padding:"4px 8px"}}>{s.id}</span>
          <div style={{flex:1,minWidth:160}}><div style={{fontWeight:600,fontSize:13}}>{s.nombre||s.email}{s.depto?" — depto "+s.depto:""}</div>
            <div style={{fontSize:12,color:"#475467"}}>{s.dir||"—"} · {tipoSolTxt(s)}{s.ctrlN?" · N° "+s.ctrlN:""} · <span style={{color:co,fontWeight:600}}>{ic} {tx}</span></div></div>
          <div style={{display:"flex",gap:6}}>
            <button style={BS(true)} onClick={()=>setVer(s)}>Ver</button>
            {s.estado==="pendiente"&&<button style={BP(true)} disabled={ocup} onClick={()=>aprobar(s)}>Aprobar</button>}
            {s.estado==="aprobado"&&<button style={BP(true)} disabled={ocup} onClick={()=>listo(s)}>Listo para retiro</button>}
            {s.estado==="listo"&&<button style={BP(true)} onClick={()=>setEnt(s)}>Entregar</button>}
          </div>
        </div>); })}
    </div>}
    {ver&&<Ventana titulo={ver.id+" — "+(ver.nombre||ver.email)} onClose={()=>setVer(null)} pie={<>
        <button style={BD(true)} disabled={ocup} onClick={()=>borrar(ver)}>Eliminar</button>
        {ver.estado==="pendiente"&&<><button style={BS(true)} disabled={ocup} onClick={()=>rechazar(ver)}>Rechazar</button><button style={BP(true)} disabled={ocup} onClick={()=>aprobar(ver)}>Aprobar y avisar</button></>}
        {ver.estado==="aprobado"&&<button style={BP(true)} disabled={ocup} onClick={()=>listo(ver)}>Listo para retiro</button>}
        {ver.estado==="listo"&&<button style={BP(true)} onClick={()=>{setEnt(ver);setVer(null);}}>Registrar entrega</button>}
      </>}>
      <div style={{...alrt("info"),marginBottom:10}}>{tipoSolTxt(ver)} · {(ESTADOS_SOL[ver.estado]||[])[1]||ver.estado}</div>
      {fila("Nombre",ver.nombre)}{fila("RUT",ver.rut)}{fila("Dirección",ver.dir)}{fila("Departamento",ver.depto)}{fila("Correo",ver.email)}{fila("Teléfono",ver.tel)}
      {fila("Control afectado",ver.ctrlN&&"N° "+ver.ctrlN)}{fila("Motivo",ver.motivo)}{fila("Creada",ver.creado)}{fila("Control entregado",ver.numCtrlNuevo&&"N° "+ver.numCtrlNuevo)}
      {ver.firma&&<div style={{marginTop:10}}><div style={{fontSize:11,color:"#475467",fontWeight:700,textTransform:"uppercase"}}>Declaración firmada</div>
        <div style={{fontSize:12,color:"#344054",margin:"4px 0 6px",lineHeight:1.6}}>Declara bajo juramento que el control {ver.ctrlN?"N° "+ver.ctrlN+" ":""}{(ver.tipoSol||ver.tipo)==="perdida"?"fue "+(ver.motivo||"extraviado/dañado")+" y no está en su poder.":"se solicita como segundo dispositivo de acceso."}</div>
        <img src={ver.firma} alt="Firma" style={{maxHeight:80,maxWidth:"100%",background:"#F8F9FB",border:"1px solid #E4E7EC",borderRadius:6}}/></div>}
      {(ver.comprobanteLink||String(ver.comprobante||"").startsWith("data:image"))&&<div style={{marginTop:10}}><div style={{fontSize:11,color:"#475467",fontWeight:700,textTransform:"uppercase",marginBottom:4}}>Comprobante de pago</div>
        {ver.comprobanteLink?<a href={ver.comprobanteLink} target="_blank" rel="noreferrer" style={{...BS(true),textDecoration:"none",display:"inline-block"}}>📎 Ver comprobante</a>:<img src={ver.comprobante} alt="Comprobante" style={{maxWidth:"100%",borderRadius:6}}/>}</div>}
    </Ventana>}
    {ent&&<EntregaCtrl sol={ent} listado={listado} guardarListado={guardarListado} cambiarEstado={cambiarEstado} showToast={showToast} onClose={()=>setEnt(null)}/>}
  </div>);
}

// Entrega del control: recibo conforme firmado (PDF + correo), control asignado en el listado y solicitud cerrada
function EntregaCtrl({sol,listado,guardarListado,cambiarEstado,showToast,onClose}){
  const hoy=hoyISO();
  const [n,setN]=useState(""), [fecha,setFecha]=useState(hoy), [firma,setFirma]=useState(""), [env,setEnv]=useState(false);
  const ocupado=n&&listado.find(c=>c.n==n&&c.estado==="Vigente"&&!(c.dir===sol.dir&&c.depto===sol.depto));
  const guardar=async()=>{
    if(!n){ showToast("Indica el N° de control entregado","error"); return; }
    if(!firma){ showToast("Falta la firma del residente","error"); return; }
    setEnv(true);
    try{
      const [y,m,d]=fecha.split("-"), f=d+"/"+m+"/"+y;
      const r=await gasPost({tipo:"recibo",tipoRecibo:"control",numControl:"un",nombre:sol.nombre||"",rut:sol.rut||"",dir:sol.dir||"",depto:sol.depto||"",fecha:fechaLarga(fecha),email:sol.email||"",firma,creado:new Date().toLocaleString("es-CL")});
      if(!r.ok) throw new Error(r.error);
      const existe=listado.some(c=>c.n==n);
      const nuevo=existe?listado.map(c=>c.n==n?{...c,dir:sol.dir,depto:sol.depto,estado:"Vigente",entrega:"Completada",fecha:f}:c)
        :[...listado,{n:parseInt(n),dir:sol.dir,depto:sol.depto,estado:"Vigente",entrega:"Completada",fecha:f,notas:sol.id}];
      await guardarListado(nuevo);
      await cambiarEstado(sol,"entregado",{numCtrlNuevo:parseInt(n),fechaEntrega:fecha});
      showToast("Entregado — control N° "+n+" asignado"+(sol.email?" y recibo enviado al residente":""),"success"); onClose();
    }catch(e){ showToast("No se pudo registrar: "+e.message,"error"); }
    setEnv(false);
  };
  return(<Ventana titulo={"Entrega de control — "+sol.id} onClose={onClose} pie={<><button style={BS(true)} onClick={onClose}>Cancelar</button><button style={BP(true)} disabled={env} onClick={guardar}>{env?"Guardando…":"Registrar entrega"}</button></>}>
    <div style={{fontSize:13,marginBottom:10}}><b>{sol.nombre}</b> · {sol.dir} depto {sol.depto} · {tipoSolTxt(sol)}</div>
    <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
      <div><label style={lbl}>N° de control entregado *</label><input type="number" style={inp} value={n} onChange={e=>setN(e.target.value)}/></div>
      <div><label style={lbl}>Fecha</label><input type="date" style={inp} value={fecha} onChange={e=>setFecha(e.target.value)}/></div>
    </div>
    {ocupado&&<div style={{...alrt("warning"),marginTop:8}}>El N° {n} figura vigente para {ocupado.dir} {ocupado.depto}. Si continúas, se reasigna a este departamento.</div>}
    <div style={{marginTop:12}}><label style={lbl}>Firma del residente (recibe conforme) *</label><Firma onChange={setFirma}/></div>
    <div style={{fontSize:11,color:"#667085",marginTop:6}}>Se genera el recibo conforme en PDF{sol.email?" y se le envía por correo":""}, y el control queda asignado en el listado.</div>
  </Ventana>);
}

function ListadoCtrl({listado,guardarListado,showToast,mob}){
  const [q,setQ]=useState(""), [fil,setFil]=useState("todos"), [ed,setEd]=useState(null), [env,setEnv]=useState(false);
  const cuenta=(d,p)=>listado.filter(c=>c.dir===d&&c.depto===p&&c.estado==="Vigente").length;
  const t=q.trim().toLowerCase();
  const vis=listado.filter(c=>(fil==="todos"||(fil==="2"?cuenta(c.dir,c.depto)>=2:c.estado===fil))&&(!t||(c.n+" "+c.dir+" "+c.depto+" "+c.notas).toLowerCase().includes(t)));
  const guardar=async()=>{ const c={...ed.c,n:parseInt(ed.c.n)||0};
    if(!c.n||!c.dir){ showToast("Falta N° o dirección","error"); return; }
    if(listado.some((x,i)=>x.n===c.n&&i!==ed.i)){ showToast("Ya existe el control N° "+c.n,"error"); return; }
    setEnv(true);
    try{ await guardarListado(ed.i<0?[...listado,c]:listado.map((x,i)=>i===ed.i?c:x)); showToast("Control guardado","success"); setEd(null); }catch(e){ showToast("No se pudo guardar: "+e.message,"error"); }
    setEnv(false); };
  const eliminar=async()=>{ if(!await confirmar("¿Quitar el control N° "+ed.c.n+" del listado?")) return; setEnv(true);
    try{ await guardarListado(listado.filter((x,i)=>i!==ed.i)); showToast("Control quitado","success"); setEd(null); }catch(e){ showToast("Error: "+e.message,"error"); } setEnv(false); };
  const setC=(k,v)=>setEd(e=>({...e,c:{...e.c,[k]:v}}));
  const nuevo=()=>setEd({i:-1,c:{n:(listado.length?Math.max(...listado.map(c=>c.n)):0)+1,dir:"",depto:"",estado:"Vigente",entrega:"No iniciada",fecha:"",notas:""}});
  const chip=(e)=>e==="Vigente"?<span style={{background:"#d1fae5",color:"#065f46",padding:"2px 8px",borderRadius:10,fontSize:11,fontWeight:700}}>Vigente</span>:<span style={{background:"#fee2e2",color:"#991b1b",padding:"2px 8px",borderRadius:10,fontSize:11,fontWeight:700}}>{e}</span>;
  return(<div>
    <div style={{display:"flex",gap:6,marginBottom:10,flexWrap:"wrap",alignItems:"center"}}>
      <input style={{...inp,maxWidth:260}} value={q} onChange={e=>setQ(e.target.value)} placeholder="Buscar N°, dirección, depto…"/>
      {[["todos","Todos"],["Vigente","Vigentes"],["Bloqueado","Bloqueados"],["2","Deptos con 2"]].map(([k,x])=><button key={k} onClick={()=>setFil(k)} style={{...BS(true),...(fil===k?{background:"#eff6ff",borderColor:"#93c5fd",color:"#1E3A5F"}:{})}}>{x}</button>)}
      <button style={{...BP(true),marginLeft:"auto"}} onClick={nuevo}>＋ Agregar</button>
    </div>
    {!listado.length&&<div style={alrt("warning")}>El listado de controles en Drive está vacío.</div>}
    <div style={{...card,padding:0,overflowX:"auto"}}>
      <table style={{width:"100%",borderCollapse:"collapse",fontSize:12}}>
        <thead><tr>{["N°","Dirección","Depto","Estado","Del depto","Entrega","Fecha","Notas"].map(h=><th key={h} style={{textAlign:"left",padding:"8px 10px",background:"#F8F9FB",color:"#475467",fontSize:11,textTransform:"uppercase",borderBottom:"1px solid #E4E7EC",whiteSpace:"nowrap"}}>{h}</th>)}</tr></thead>
        <tbody>{vis.map(c=>{ const i=listado.indexOf(c), k=cuenta(c.dir,c.depto);
          return(<tr key={c.n} onClick={()=>setEd({i,c:{...c}})} style={{cursor:"pointer",borderBottom:"1px solid #EEF0F3"}}>
            <td style={{padding:"7px 10px",fontWeight:700}}>{c.n}</td><td style={{padding:"7px 10px",whiteSpace:"nowrap"}}>{c.dir}</td><td style={{padding:"7px 10px",fontWeight:600}}>{c.depto}</td>
            <td style={{padding:"7px 10px"}}>{chip(c.estado)}</td><td style={{padding:"7px 10px",color:k>=2?"#1d4ed8":"#475467",fontWeight:k>=2?700:400}}>{c.dir==="Administración"?"—":k}</td>
            <td style={{padding:"7px 10px",color:"#475467"}}>{c.entrega||"—"}</td><td style={{padding:"7px 10px",color:"#475467",whiteSpace:"nowrap"}}>{c.fecha||"—"}</td><td style={{padding:"7px 10px",color:"#475467"}}>{c.notas||"—"}</td>
          </tr>); })}</tbody>
      </table>
    </div>
    <div style={{fontSize:11,color:"#667085",marginTop:6}}>Toca una fila para editarla. Máximo 2 controles vigentes por departamento.</div>
    {ed&&<Ventana titulo={ed.i<0?"Agregar control":"Control N° "+listado[ed.i].n} onClose={()=>setEd(null)} pie={<>
        {ed.i>=0&&<button style={BD(true)} disabled={env} onClick={eliminar}>Quitar</button>}
        <button style={BS(true)} onClick={()=>setEd(null)}>Cancelar</button><button style={BP(true)} disabled={env} onClick={guardar}>{env?"Guardando…":"Guardar"}</button></>}>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
        <div><label style={lbl}>N° control</label><input type="number" style={inp} value={ed.c.n} onChange={e=>setC("n",e.target.value)}/></div>
        <div><label style={lbl}>Estado</label><select style={sel} value={ed.c.estado} onChange={e=>setC("estado",e.target.value)}><option>Vigente</option><option>Bloqueado</option></select></div>
        <div><label style={lbl}>Dirección</label><select style={sel} value={ed.c.dir} onChange={e=>setC("dir",e.target.value)}><option value="">Seleccione…</option>{[...DIRECCIONES_ED,"Administración"].map(d=><option key={d}>{d}</option>)}</select></div>
        <div><label style={lbl}>Depto</label><select style={sel} value={ed.c.depto} onChange={e=>setC("depto",e.target.value)}><option value="">—</option>{[...DEPTOS_ED,"—"].map(d=><option key={d}>{d}</option>)}</select></div>
        <div><label style={lbl}>Entrega</label><select style={sel} value={ed.c.entrega} onChange={e=>setC("entrega",e.target.value)}>{["Completada","No iniciada","—"].map(d=><option key={d}>{d}</option>)}</select></div>
        <div><label style={lbl}>Fecha</label><input style={inp} value={ed.c.fecha} onChange={e=>setC("fecha",e.target.value)} placeholder="dd/mm/aaaa"/></div>
        <div style={{gridColumn:"1/-1"}}><label style={lbl}>Notas</label><input style={inp} value={ed.c.notas} onChange={e=>setC("notas",e.target.value)}/></div>
      </div>
      {ed.c.estado==="Vigente"&&ed.c.dir&&ed.c.dir!=="Administración"&&cuenta(ed.c.dir,ed.c.depto)-(ed.i>=0&&listado[ed.i].estado==="Vigente"&&listado[ed.i].dir===ed.c.dir&&listado[ed.i].depto===ed.c.depto?1:0)>=2&&<div style={{...alrt("warning"),marginTop:10}}>Este departamento ya tiene 2 controles vigentes.</div>}
    </Ventana>}
  </div>);
}

function EnviarLinkCtrl({sols,showToast,alEnviar,init}){
  const [tipo,setTipo]=useState(init?.tipo||""), [email,setEmail]=useState(init?.email||""), [nombre,setNombre]=useState(init?.nombre||""), [env,setEnv]=useState(false);
  const enviar=async()=>{
    const e=email.trim().toLowerCase();
    if(!tipo){ showToast("Elige el tipo de solicitud","error"); return; }
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)){ showToast("Correo no válido","error"); return; }
    setEnv(true);
    try{
      const actual=await gasListar("Controles");
      const previa=actual.find(s=>String(s.email||"").toLowerCase()===e&&(s.tipoSol||s.tipo)===tipo&&!["entregado","rechazado"].includes(s.estado));
      const n=actual.map(s=>parseInt(String(s.id||"").replace(/\D/g,""))||0);
      const id=previa?previa.id:"SOL-"+String((n.length?Math.max(...n):0)+1).padStart(4,"0");
      const url="https://com12norte.github.io/administracion-edificio/solicitud.html?tipo="+tipo+"&id="+id;
      const j=await gasPost({tipo:"enviar_link_ctrl",id,tipoSol:tipo,nombre:nombre.trim()||"Residente",email:e,url,tipoLabel:tipo==="perdida"?"Perdida/Falla de Control":"2 Control Remoto",
        estado:previa?previa.estado:"link_enviado",creado:previa?previa.creado:new Date().toLocaleString("es-CL"),reenvio:!!previa});
      if(!j.ok) throw new Error(j.error);
      showToast((previa?"Link reenviado ("+id+")":"Link enviado ("+id+")")+" a "+e,"success"); setEmail(""); setNombre(""); alEnviar();
    }catch(ex){ showToast("No se pudo enviar: "+ex.message,"error"); }
    setEnv(false);
  };
  const Opc=({v,ico,t,d})=>(<button type="button" onClick={()=>setTipo(v)} style={{flex:1,padding:"14px 10px",borderRadius:10,cursor:"pointer",textAlign:"center",border:"1.5px solid "+(tipo===v?"#1E3A5F":"#E4E7EC"),background:tipo===v?"#eff6ff":"#fff"}}>
    <div style={{fontSize:24}}>{ico}</div><div style={{fontWeight:700,fontSize:13,marginTop:4}}>{t}</div><div style={{fontSize:11,color:"#475467"}}>{d}</div></button>);
  return(<div style={{...card,maxWidth:620,padding:16}}>
    <div style={{fontWeight:700,fontSize:15}}>Enviar link al residente</div>
    <div style={{fontSize:12,color:"#475467",marginBottom:12}}>El residente completa la declaración, la firma y el comprobante de pago desde su celular, cuando quiera. Si ya tiene una solicitud abierta del mismo tipo, se le reenvía la misma.</div>
    <div style={{display:"flex",gap:10,marginBottom:12}}><Opc v="perdida" ico="🚨" t="Pérdida / falla" d="Declaración + reposición $15.000"/><Opc v="segundo" ico="➕" t="2° control" d="Segundo control $15.000"/></div>
    <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
      <div><label style={lbl}>Correo del residente *</label><input type="email" style={inp} value={email} onChange={e=>setEmail(e.target.value)} placeholder="residente@correo.com"/></div>
      <div><label style={lbl}>Nombre</label><input style={inp} value={nombre} onChange={e=>setNombre(e.target.value)} placeholder="Opcional"/></div>
    </div>
    <div style={{display:"flex",justifyContent:"flex-end",marginTop:12}}><button style={BP(true)} disabled={env} onClick={enviar}>{env?"Enviando…":"✉ Enviar link"}</button></div>
  </div>);
}

// ── Registro de Copropietarios (maestro de unidades y personas) ──
const CP_URL_PUBLICO="https://com12norte.github.io/administracion-edificio/copropietario.html";
const cpPost=async(accion,extra)=>{ const j=await gasPost({accion,...(extra||{})}); return j.resultado||j; };
const cpMail=r=>{ const d=r.datos||{}; return String(d.prop_mail||d.res_mail||"").trim(); };
const CP_BADGE={vigente:["✅ Al día","#d1fae5","#065f46"],revisar:["🕐 Por validar","#dbeafe","#1e40af"],devuelto:["↩️ Devuelto","#fef3c7","#92400e"],debe:["❗ Debe actualizar","#fee2e2","#991b1b"],sinreg:["⚪ Sin registro","#e5e7eb","#374151"]};
const CP_DOC={dominio:"Certificado de dominio",ci_dueno:"Cédula propietario",contrato:"Contrato arriendo",ci_arrendatario:"Cédula arrendatario",mandato:"Mandato corredor"};
// El servidor pide el certificado de dominio del año en curso: uno de años anteriores cuenta como faltante
// "No corresponde": archivo que no es del registro (ej. comprobante de gastos comunes traído del correo). Se guarda como rechazado con este motivo y se oculta.
const MOTIVO_NC="No corresponde (no es un documento del registro)";
const esNC=x=>x.estado==="rechazado"&&x.motivo===MOTIVO_NC;
// Motivos frecuentes para devolver la ficha o rechazar un documento (se pueden editar antes de enviar)
const LEY_CP="Según la Ley N° 21.442 de Copropiedad Inmobiliaria y su reglamento, la administración debe mantener actualizado el Registro de Copropietarios con la información de cada unidad, sus propietarios y ocupantes.";
const MOTIVOS_CP=[
  ["datos","Faltan datos de la ficha","Su ficha está incompleta: faltan datos obligatorios del propietario (nombre completo, RUT, teléfono y correo) y/o de los residentes de la unidad. Por favor complete los datos faltantes en su enlace."],
  ["dominio","Falta certificado de dominio","Falta el certificado de dominio vigente de la unidad, emitido por el Conservador de Bienes Raíces, que acredita quién es el propietario. Puede obtenerlo en línea en el sitio del Conservador de Bienes Raíces de Viña del Mar."],
  ["dominio_venc","Certificado de dominio antiguo","El certificado de dominio enviado no está vigente: se requiere uno emitido en "+new Date().getFullYear()+". Por favor adjunte un certificado actualizado."],
  ["titular","Titular no coincide","El certificado de dominio indica como propietario(a) a {titular}, que no coincide con quien figura en la ficha ({prop}). Si la unidad cambió de dueño, el nuevo propietario debe completar el registro con sus datos; si se trata de un copropietario o cónyuge, indíquelo en la ficha y adjunte el certificado que lo acredite."],
  ["ci","Falta cédula / cédula vencida","Falta la cédula de identidad del propietario, o la enviada está vencida o no se lee completa (ambos lados). Por favor adjunte una copia vigente y legible."],
  ["ilegible","Documento ilegible","El documento enviado no se puede leer (imagen borrosa, cortada o con poca luz). Por favor envíe una copia nítida y completa, de preferencia en PDF o foto tomada de frente."],
  ["no_unidad","No corresponde a la unidad","El documento enviado no corresponde a esta unidad o a su propietario (dirección, departamento o nombre no coinciden). Por favor revise y adjunte el documento correcto."],
  ["arriendo","Falta contrato de arriendo","La unidad está declarada como arrendada, pero falta el contrato de arriendo vigente y/o la cédula del arrendatario. El propietario debe informar a la administración quiénes ocupan la unidad."],
  ["mandato","Falta mandato del corredor","La ficha fue completada por un corredor o tercero, pero falta el mandato o poder que lo autoriza a actuar en nombre del propietario."],
  ["emergencia","Falta contacto de emergencia","Falta el contacto de emergencia (nombre, parentesco y teléfono). Es necesario para el Plan de Emergencia y Evacuación del edificio."],
  ["ocupantes","Faltan datos de ocupantes","Faltan datos de los residentes de la unidad (cantidad de personas, menores, adultos mayores, personas con movilidad reducida o electrodependientes). Esta información se usa para el Plan de Emergencia y Evacuación."],
];
// Arma el texto del motivo con varios puntos numerados y la referencia legal una sola vez al final
const LEY_IDS=["datos","dominio","dominio_venc","arriendo","titular"];
const armarMotivo=(ids,nota,ctx={})=>{ const ms=MOTIVOS_CP.filter(m=>ids.includes(m[0])).map(m=>[m[0],m[1],m[2].replace("{titular}",ctx.titular||"otra persona").replace("{prop}",ctx.prop||"el propietario registrado")]); if(!ms.length) return nota||"";
  const cuerpo=ms.length===1?ms[0][2]:"Su registro requiere las siguientes correcciones:\n"+ms.map((m,i)=>(i+1)+". "+m[2]).join("\n");
  return cuerpo+(ms.some(m=>LEY_IDS.includes(m[0]))?"\n\n"+LEY_CP:"")+(nota?"\n\n"+nota:""); };
// Inscripción en el formato del Conservador: "Fojas 4521 Número 5233 Año 2018" (números sin puntos)
const soloNum=v=>String(v||"").replace(/[^0-9]/g,"");
const textoInscripcion=i=>{ i=i||{}; const f=soloNum(i.fojas), n=soloNum(i.numero), a=soloNum(i.anio);
  return (f||n||a)?["Fojas "+(f||"—"),"Número "+(n||"—"),"Año "+(a||"—")].join(" "):""; };
// Nombre propio: "JUAN PÉREZ DE LA FUENTE" → "Juan Pérez de la Fuente" (también con guiones: "Pérez-Cotapos")
const nombrePropio=v=>String(v||"").trim().replace(/\s+/g," ").toLowerCase().split(" ").map((w,i)=>
  i>0&&["de","del","la","las","los","y","e","da","van","von"].includes(w)?w:w.split("-").map(p=>p.charAt(0).toUpperCase()+p.slice(1)).join("-")).join(" ");
// Fecha de la última revisión (las fichas antiguas solo tienen fechaValidacion)
const revFecha=r=>r.revisadoEl||r.fechaValidacion||"";
// Estado de revisión según los documentos: revisada (todos vistos), pendiente (falta alguno), sin revisar (ninguno), sin documentos
const estadoRevision=r=>{ const docs=(r.docs||[]).filter(x=>!esNC(x)); if(!docs.length) return "sindocs";
  const vistos=docs.filter(x=>x.estado==="validado"||x.estado==="rechazado").length;
  return vistos===docs.length?"revisada":vistos?"pendiente":"sinrevisar"; };
const REV_TXT={revisada:["✔ Revisada","#065f46"],pendiente:["◐ Pendiente","#b45309"],sinrevisar:["○ Sin revisar","#D92D20"],sindocs:["Sin documentos","#667085"]};
const fmtFechaCorta=iso=>{ if(!iso) return ""; const m=String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/); if(m) return m[3]+"-"+m[2]+"-"+m[1]; // fecha sin hora: se muestra tal cual (sin correr por zona horaria)
  const d=new Date(iso); return isNaN(d)?String(iso):d.toLocaleDateString("es-CL",{day:"2-digit",month:"2-digit",year:"numeric"}); };
const domVencido=x=>!!x.fecha&&parseInt(String(x.fecha).slice(0,4),10)<new Date().getFullYear();
const CP_TIPOS_DOC={sin_clasificar:"Sin clasificar",dominio:"Certificado de dominio",ci_dueno:"Cédula propietario",ci_arrendatario:"Cédula arrendatario",contrato:"Contrato arriendo",mandato:"Mandato corredor",otro:"Otro"};
const CP_ETIQ=[["Propietario",null],["prop_nombre","Nombre"],["prop_rut","RUT"],["prop_fnac","Nacimiento"],["prop_nac","Nacionalidad"],["prop_tel","Teléfono"],["prop_mail","Correo"],["conyuge_nombre","Cónyuge/pareja"],["conyuge_rut","RUT cónyuge"],["uso","Uso de la residencia"],["resid_principal","Residencia principal del dueño"],
  ["Residente principal",null],["res_nombre","Nombre"],["res_rut","RUT"],["res_fnac","Nacimiento"],["res_nac","Nacionalidad"],["res_tel","Teléfono"],["res_mail","Correo"],
  ["Unidad",null],["n_res","Residentes"],["n_disc","Con discapacidad"],["n_movred","Movilidad reducida"],["n_nohisp","No hispanoparlantes"],["n_electro","Electrodependientes"],["n_menores","Menores"],["n_adultos","Adultos mayores"],["mascota","Mascota"],["masc_tipo","Tipo"],["masc_det","Nombre y color"],["masc_reg","Reg. Nacional"],
  ["Emergencia",null],["em_nombre","Contacto"],["em_par","Parentesco"],["em_tel","Teléfono"]];
const csvDescargar=(nombre,filas)=>{ const q=v=>'"'+String(v==null?"":v).replace(/"/g,'""')+'"'; const csv=filas.map(r=>r.map(q).join(",")).join("\n");
  const a=document.createElement("a"); a.href=URL.createObjectURL(new Blob(["﻿"+csv],{type:"text/csv;charset=utf-8"})); a.download=nombre; a.click(); };
const copiarTexto=(t,ok)=>{ (navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(ok).catch(()=>window.prompt("Copia el link:",t)); };
// Importación del CSV de respuestas del Google Form
function cpParseCSV(t){ const rows=[]; let row=[],c="",q=false;
  for(let i=0;i<t.length;i++){ const ch=t[i];
    if(q){ if(ch==='"'){ if(t[i+1]==='"'){c+='"';i++;} else q=false; } else c+=ch; }
    else if(ch==='"') q=true; else if(ch===","){row.push(c);c="";} else if(ch==="\n"){row.push(c);rows.push(row);row=[];c="";} else if(ch!=="\r") c+=ch; }
  if(c||row.length){row.push(c);rows.push(row);} return rows; }
const cpN=s=>String(s||"").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g,"").replace(/\s+/g," ").trim();
function cpKeyDe(h){ const n=cpN(h), res=n.includes("copropietario o residente");
  const t=[[n.startsWith("marca temporal"),"_ts"],[n.startsWith("direccion de unidad"),"_dir"],[n.startsWith("letra y numero"),"_depto"],[n.startsWith("direccion de la residencia"),"resid_principal"],
    [n.startsWith("nombre completo del conyuge"),"conyuge_nombre"],[n.startsWith("rut")&&n.includes("conyuge"),"conyuge_rut"],
    [n.startsWith("nombre completo")&&res,"res_nombre"],[n.startsWith("rut")&&res,"res_rut"],[n.startsWith("fecha de nacimiento")&&res,"res_fnac"],[n.startsWith("nacionalidad")&&res,"res_nac"],[n.startsWith("numero de telefono")&&res,"res_tel"],[n.startsWith("mail")&&res,"res_mail"],
    [n.startsWith("nombre completo del propietario"),"prop_nombre"],[n.startsWith("rut")&&n.includes("propietario"),"prop_rut"],[n.startsWith("fecha de nacimiento")&&n.includes("propietario"),"prop_fnac"],[n.startsWith("nacionalidad")&&n.includes("propietario"),"prop_nac"],[n.startsWith("numero de telefono")&&n.includes("propietario"),"prop_tel"],[n.startsWith("mail")&&n.includes("propietario"),"prop_mail"],
    [n.startsWith("uso de la residencia"),"uso"],[n.startsWith("numero de residente"),"n_res"],[n.includes("con discapacidad"),"n_disc"],[n.includes("movilidad reducida"),"n_movred"],[n.includes("no hispano"),"n_nohisp"],[n.includes("electrodependiente"),"n_electro"],[n.includes("menores de edad"),"n_menores"],[n.includes("adultos mayores"),"n_adultos"],
    [n.startsWith("tiene mascota"),"mascota"],[n.startsWith("tipo de mascota"),"masc_tipo"],[n.startsWith("senale nombre"),"masc_det"],[n.startsWith("esta registrada"),"masc_reg"],
    [n.startsWith("nombre de la persona"),"em_nombre"],[n.startsWith("tipo de parentesco"),"em_par"],[n.startsWith("numero de telefono de la persona"),"em_tel"]];
  const f=t.find(x=>x[0]); return f?f[1]:null; }
const cpFecha=v=>{ v=String(v||"").trim(); const m=v.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/); return m?m[3]+"-"+m[2].padStart(2,"0")+"-"+m[1].padStart(2,"0"):v; };
const cpRutFmt=v=>{ v=String(v||"").replace(/[^0-9kK]/g,"").toUpperCase(); if(v.length<2) return v; return v.slice(0,-1).replace(/\B(?=(\d{3})+(?!\d))/g,".")+"-"+v.slice(-1); };

function CopropietariosView({showToast,mob,rol,reqs=[]}){
  const comite=rol==="Comite";
  const [data,setData]=useState(null), [anio,setAnio]=useState(new Date().getFullYear()), [err,setErr]=useState("");
  const [fil,setFil]=useState("todos"), [q,setQ]=useState(""), [abierto,setAbierto]=useState(null), [ocup,setOcup]=useState(""), [invitar,setInvitar]=useState(false);
  const fileRef=useRef(null);
  // Cambios de documentos: se ven al instante, se guardan en orden (uno a la vez, para que no se pisen)
  // y el registro completo se refresca en silencio cuando se deja de hacer cambios.
  const colaRef=useRef(Promise.resolve()), timerRef=useRef(null), [guardando,setGuardando]=useState(0);
  const parche=(id,fn)=>setData(d=>(d||[]).map(r=>r.id===id?fn(r):r));
  const recargarLuego=()=>{ clearTimeout(timerRef.current); timerRef.current=setTimeout(()=>{ cpPost("coprop_listar").then(r=>{ if(r.ok){ setData(r.data||[]); if(r.anio) setAnio(r.anio); } }).catch(()=>{}); },2500); };
  const encolar=(accion,datos,alFallar)=>{ setGuardando(n=>n+1);
    colaRef.current=colaRef.current.then(async()=>{
      try{ const x=await cpPost(accion,datos); if(!x.ok) throw new Error(x.error||"No se guardó"); recargarLuego(); }
      catch(e){ showToast("No se guardó el cambio: "+e.message+". Se recargó el registro.","error"); if(alFallar) alFallar(); cargar(); }
      finally{ setGuardando(n=>n-1); } }); };
  useEffect(()=>()=>clearTimeout(timerRef.current),[]);
  const cargar=async()=>{ setErr(""); try{ const r=await cpPost("coprop_listar"); if(!r.ok) throw new Error(r.error||"Error"); setData(r.data||[]); if(r.anio) setAnio(r.anio); return r.data||[]; }catch(e){ setErr(e.message); setData(d=>d||[]); return null; } };
  useEffect(()=>{ cargar(); },[]);
  const estado=r=>r.estado==="sin_registro"?"sinreg":r.anio===anio&&r.estado==="aprobado"?"vigente":r.anio===anio&&r.estado==="pendiente_revision"?"revisar":r.estado==="devuelto"?"devuelto":"debe";
  const herramienta=async(clave,aviso,fn)=>{ setOcup(clave); showToast(aviso,"info"); try{ await fn(); }catch(e){ showToast("Error: "+e.message,"error"); } setOcup(""); };
  const [masivo,setMasivo]=useState(false), [excel,setExcel]=useState(false), [seguir,setSeguir]=useState(false);
  // Registros recibidos ("Hemos recibido su Registro…"): se revisan obligatoriamente, uno tras otro
  const porRevisar=(data||[]).filter(r=>estado(r)==="revisar").sort((a,b)=>String(a.fechaEnvio||"").localeCompare(String(b.fechaEnvio||"")));
  const [enCola,setEnCola]=useState(false), vistoRef=useRef(new Set()), autoRef=useRef(false);
  const siguienteRevision=()=>{ const s=porRevisar.find(r=>!vistoRef.current.has(r.id)); if(s){ vistoRef.current.add(s.id); setEnCola(true); setAbierto(s.id); } else { setEnCola(false); setAbierto(null); vistoRef.current=new Set(); showToast("No quedan registros recibidos por revisar","success"); } };
  useEffect(()=>{ if(!comite&&data&&!autoRef.current&&porRevisar.length){ autoRef.current=true; siguienteRevision(); } },[data]);
  const recordarTodos=async ()=>{ if(!await confirmar("¿Enviar recordatorio con link personal a las unidades que deben actualizar? (máx. 70 correos por día)")) return;
    herramienta("rec","Enviando recordatorios…",async()=>{ const r=await cpPost("coprop_recordar",{ids:"morosos"}); if(!r.ok) throw new Error(r.error); showToast("Enviados: "+r.enviados+" · sin correo: "+r.sinCorreo,"success"); cargar(); }); };
  const sincDocs=()=>herramienta("sinc","Sincronizando con el Listado de Documentos…",async()=>{ const r=await cpPost("coprop_sincdocs"); if(!r.ok) throw new Error(r.error); showToast("Listado leído: "+r.filasLeidas+" unidades · "+r.unidadesNuevasSinRegistro+" sin registro · "+r.sinCarpeta+" sin carpeta","success"); cargar(); });
  const indexar=()=>herramienta("idx","Indexando carpetas de Drive…",async()=>{ const r=await cpPost("coprop_indexar"); if(!r.ok) throw new Error(r.error); showToast(r.archivosIndexados+" archivos nuevos en "+r.unidadesRevisadas+" carpetas","success"); cargar(); });
  const traerCorreo=()=>herramienta("mail","Trayendo adjuntos del correo… puede tardar unos minutos",async()=>{ const r=await cpPost("coprop_importarcorreo"); if(!r.ok) throw new Error(r.error); showToast(r.archivosGuardados+" archivos guardados · "+(r.mensaje||""),"success"); cargar(); });
  const unir=async ()=>{ if(!await confirmar("Se juntarán las unidades repetidas (misma calle y depto escritos distinto, por ejemplo \"1052\" y \"12 Norte 1052\"). Se conserva la que tiene datos y se le suman documentos y carpeta. ¿Continuar?")) return;
    herramienta("unir","Buscando unidades repetidas…",async()=>{ const r=await cpPost("coprop_unir"); if(!r.ok) throw new Error(r.error); showToast(r.unidos?"Se juntaron "+r.unidos+" unidades repetidas · quedan "+r.total:"No había unidades repetidas","success"); cargar(); }); };
  // Documentos acumulados: por tipo queda solo el más reciente; los anteriores van a la carpeta "Anteriores" en Drive
  const ordenarDocs=()=>herramienta("ord","Revisando documentos acumulados…",async()=>{ const s=await cpPost("coprop_ordenar",{simular:true}); if(!s.ok) throw new Error(s.error);
    if(!s.archivados){ showToast("No hay documentos acumulados: cada unidad tiene solo el más reciente","success"); return; }
    if(!await confirmar(s.archivados+" documento(s) anterior(es) en "+s.unidades+" unidad(es) se sacarán del registro y se moverán a la carpeta \"Anteriores\" de cada unidad en Drive (no se borran).\n\n"+(s.detalle||[]).join("\n")+"\n\n¿Continuar?")) return;
    const r=await cpPost("coprop_ordenar"); if(!r.ok) throw new Error(r.error); showToast(r.archivados+" documentos anteriores archivados en "+r.unidades+" unidades","success"); cargar(); });
  const limpiar=tipo=>herramienta(tipo==="nc"?"nc":"rep",tipo==="nc"?"Contando archivos \"no corresponde\"…":"Buscando archivos repetidos… puede tardar unos minutos",async()=>{ if(await limpiarArchivosCoprop({tipo,showToast})) cargar(); });
  const leerTodos=async ()=>{ if(!await confirmar("Se leerán los certificados de dominio de las unidades que aún no tienen la inscripción cargada. Tarda unos segundos por unidad; si quedan pendientes, vuelve a presionar. ¿Continuar?")) return;
    herramienta("ocr","Leyendo certificados… puede tardar unos minutos",async()=>{ const r=await cpPost("coprop_leerdominio",{}); if(!r.ok) throw new Error(r.error);
      showToast("Leídos: "+r.leidos+(r.pendientes?" · quedan "+r.pendientes+" (presiona de nuevo)":"")+(r.sinCertificado?" · sin certificado: "+r.sinCertificado:"")+(r.fallos&&r.fallos.length?" · con error: "+r.fallos.length:""),r.fallos&&r.fallos.length?"error":"success"); cargar(); }); };
  const faltantes=()=>{ const f=(data||[]).filter(r=>(r.faltan||[]).length).sort((a,b)=>(a.direccion+a.depto).localeCompare(b.direccion+b.depto,"es",{numeric:true}));
    if(!f.length){ showToast("No hay documentos faltantes","success"); return; }
    csvDescargar("documentos_faltantes.csv",[["Dirección","Depto","Propietario","Correo","Estado registro","Documentos que faltan","Observación listado"],...f.map(r=>[r.direccion,r.depto,(r.datos||{}).prop_nombre,cpMail(r),CP_BADGE[estado(r)][0],r.faltan.map(t=>CP_DOC[t]||t).join(" + "),r.obsListado])]); };
  const importar=async e=>{ const file=e.target.files[0]; e.target.value=""; if(!file) return;
    const rows=cpParseCSV(await file.text()).filter(r=>r.some(x=>x.trim()));
    if(rows.length<2){ showToast("CSV vacío","error"); return; }
    const keys=rows[0].map(cpKeyDe), falta=["_dir","_depto","prop_nombre","prop_rut"].filter(k=>!keys.includes(k));
    if(falta.length){ showToast("No reconozco columnas: "+falta.join(", ")+". ¿Es el CSV de respuestas del Form?","error"); return; }
    const regs=rows.slice(1).map(r=>{ const d={}; keys.forEach((k,i)=>{ if(k&&!k.startsWith("_")&&r[i]!==undefined) d[k]=r[i].trim(); });
      ["prop_fnac","res_fnac"].forEach(k=>{ if(d[k]) d[k]=cpFecha(d[k]); }); ["prop_rut","res_rut","conyuge_rut"].forEach(k=>{ if(d[k]) d[k]=cpRutFmt(d[k]); });
      if(d.mascota) d.mascota=/^s/i.test(d.mascota)?"Sí":"No";
      const m=String(r[keys.indexOf("_ts")]||"").match(/(\d{4})-\d{2}|\/(\d{4})/);
      return {anio:m?parseInt(m[1]||m[2],10):anio,direccion:(r[keys.indexOf("_dir")]||"").trim(),depto:(r[keys.indexOf("_depto")]||"").trim(),datos:d}; }).filter(x=>x.direccion&&x.depto);
    if(!regs.length){ showToast("Sin filas válidas","error"); return; }
    if(!await confirmar("Se importarán "+regs.length+" respuestas como Registro "+anio+" (quedan \"Al día\"). Si una unidad aparece repetida, queda la última fila. ¿Continuar?")) return;
    herramienta("imp","Importando…",async()=>{ const r=await cpPost("coprop_importar",{registros:regs,anio}); if(!r.ok) throw new Error(r.error); showToast("Importado: "+r.nuevos+" nuevas, "+r.actualizados+" actualizadas","success"); cargar(); }); };

  if(data===null) return <div style={{...card,color:"#475467"}}>Cargando registro…</div>;
  const cnt={vigente:0,revisar:0,devuelto:0,debe:0,sinreg:0,sincorreo:0,faltan:0};
  data.forEach(r=>{ cnt[estado(r)]++; if(!cpMail(r)) cnt.sincorreo++; if((r.faltan||[]).length) cnt.faltan++; });
  const t=q.toLowerCase().replace(/[.\-]/g,"");
  const vis=data.filter(r=>{ if(fil==="sincorreo"?!!cpMail(r):fil==="faltan"?!(r.faltan||[]).length:fil==="sinrevisar"?estadoRevision(r)!=="sinrevisar":fil==="revpendiente"?estadoRevision(r)!=="pendiente":fil==="sintipo"?!(r.docs||[]).some(x=>!esNC(x)&&(x.tipo||"sin_clasificar")==="sin_clasificar"):(fil!=="todos"&&estado(r)!==fil)) return false;
    if(!t) return true; const d=r.datos||{}; return (r.direccion+" "+r.depto+" "+(d.prop_nombre||"")+" "+(d.prop_rut||"")+" "+(d.res_nombre||"")+" "+textoInscripcion(r.inscripcion)+" "+((r.inscripcion||{}).titular||"")).toLowerCase().replace(/[.\-]/g,"").includes(t); })
    .sort((a,b)=>(a.direccion+a.depto).localeCompare(b.direccion+b.depto,"es",{numeric:true}));
  const kpi=(k,tx,n,c)=><button key={k} onClick={()=>setFil(fil===k?"todos":k)} style={{textAlign:"left",background:fil===k?"#eff6ff":"#fff",border:"1px solid "+(fil===k?"#93c5fd":"#E4E7EC"),borderLeft:"4px solid "+c,borderRadius:8,padding:"8px 10px",cursor:"pointer"}}>
    <div style={{fontSize:20,fontWeight:800,color:"#101828"}}>{n}</div><div style={{fontSize:11,color:"#475467"}}>{tx}</div></button>;
  const herr=[["🔗 Copiar link público",()=>copiarTexto(CP_URL_PUBLICO,()=>showToast("Link público copiado","success")),""],["📧 Recordar a los que deben",recordarTodos,"rec"],["📂 Sincronizar documentos",sincDocs,"sinc"],
    ["🗂️ Indexar carpetas de Drive",indexar,"idx"],["✉️ Traer adjuntos del correo",traerCorreo,"mail"],["📄 Leer certificados de dominio",leerTodos,"ocr"],["🧩 Juntar unidades repetidas",unir,"unir"],["🗑 Eliminar archivos \"no corresponde\"",()=>limpiar("nc"),"nc"],["🔍 Eliminar archivos repetidos",()=>limpiar("repetidos"),"rep"],["📚 Dejar solo el documento más reciente",ordenarDocs,"ord"],["⬇️ Faltantes (CSV)",faltantes,""],["📥 Importar CSV del Form",()=>fileRef.current.click(),"imp"]];
  const fichaAbierta=abierto&&data?data.find(x=>x.id===abierto):null;
  if(fichaAbierta) return(<FichaCoprop r={fichaAbierta} estado={estado} cargar={cargar} showToast={showToast} onClose={async ()=>{ if(enCola&&porRevisar.some(r=>!vistoRef.current.has(r.id))&&await confirmar("Quedan registros recibidos por revisar. ¿Pasar al siguiente?")) siguienteRevision(); else { setEnCola(false); setAbierto(null); } }} parche={parche} encolar={encolar} guardando={guardando} comite={comite} reqs={reqs}/>);
  return(<div>
    {err&&<div style={alrt("error")}>{err}</div>}
    {comite&&<div style={alrt("info")}>Acceso del Comité: puedes ver las fichas y corregir sus datos con «✏️ Editar datos». Cada cambio queda registrado con tu nombre. Aprobar, devolver, enviar correos e importar lo hace la administración.</div>}
    {!comite&&porRevisar.length>0&&<div role="alert" style={{display:"flex",alignItems:"center",gap:12,flexWrap:"wrap",background:"#FEF3F2",border:"1.5px solid #FDA29B",borderRadius:12,padding:"12px 14px",marginBottom:12}}>
      <div style={{flex:"1 1 260px"}}><div style={{fontWeight:700,color:"#B42318"}}>🔔 {porRevisar.length} registro{porRevisar.length===1?"":"s"} {anio} recibido{porRevisar.length===1?"":"s"} esperando tu revisión</div>
        <div style={{fontSize:12,color:"#475467"}}>Revisa los datos y documentos de cada uno y luego apruébalo o devuélvelo con motivo. Este aviso se mantiene hasta que no quede ninguno.</div></div>
      <button style={BP(true)} onClick={()=>{ vistoRef.current=new Set(); siguienteRevision(); }}>Revisar ahora →</button>
    </div>}
    <div style={{display:"grid",gridTemplateColumns:mob?"repeat(2,1fr)":"repeat(auto-fit,minmax(120px,1fr))",gap:8,marginBottom:12}}>
      {kpi("todos","Unidades",data.length,"#1E3A5F")}{kpi("vigente","Al día "+anio,cnt.vigente,"#059669")}{kpi("revisar","Por validar",cnt.revisar,"#2563eb")}{kpi("devuelto","Devueltos",cnt.devuelto,"#d97706")}
      {kpi("debe","Deben actualizar",cnt.debe,"#D92D20")}{kpi("sinreg","Sin registro",cnt.sinreg,"#6b7280")}{kpi("faltan","Faltan documentos",cnt.faltan,"#b45309")}{kpi("sincorreo","Sin correo",cnt.sincorreo,"#9ca3af")}{kpi("sinrevisar","Docs sin revisar",data.filter(r=>estadoRevision(r)==="sinrevisar").length,"#D92D20")}{kpi("revpendiente","Revisión pendiente",data.filter(r=>estadoRevision(r)==="pendiente").length,"#b45309")}{kpi("sintipo","Docs sin tipo",data.filter(r=>(r.docs||[]).some(x=>!esNC(x)&&(x.tipo||"sin_clasificar")==="sin_clasificar")).length,"#f59e0b")}
    </div>
    <div style={{display:"flex",gap:8,marginBottom:10,flexWrap:"wrap",alignItems:"center"}}>
      <input style={{...inp,maxWidth:340}} value={q} onChange={e=>setQ(e.target.value)} placeholder="Buscar dirección, depto, nombre, RUT o fojas/número…"/>
      <span style={{fontSize:12,color:"#475467"}}>{vis.length} de {data.length}</span>
      <button style={{...BS(true),marginLeft:"auto"}} onClick={cargar}>↻ Actualizar</button>
    </div>
    {!comite&&<div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:10}}>
      <button style={BP(true)} disabled={!!ocup} onClick={()=>setMasivo(true)}>📣 Envío masivo</button>
      <button style={BS(true)} onClick={()=>setExcel(true)}>📥 Complementar desde Excel</button>
      <button style={seguir?BP(true):BS(true)} onClick={()=>setSeguir(v=>!v)}>📋 Seguimiento{seguir?" ✓":""}</button>
      <button style={BS(true)} onClick={()=>setInvitar(true)}>➕ Invitar propietario nuevo</button>
      <button style={BS(true)} onClick={()=>copiarTexto(CP_URL_PUBLICO,()=>showToast("Link para arrendatarios y nuevos copiado","success"))}>🔗 Link para arrendatarios</button>
      <button style={BS(true)} onClick={async()=>{ const u=(data||[]).filter(r=>estado(r)==="sinreg"&&r.token).sort((a,b)=>(a.direccion+a.depto).localeCompare(b.direccion+b.depto,"es",{numeric:true}));
        if(!u.length){ showToast("No hay unidades sin registro (o falta actualizar: presiona ↻)","info"); return; }
        if(await confirmar("Se prepararán "+u.length+" cartas (una por unidad sin registro), cada una con su código QR personal, para dejar en el buzón. ¿Continuar?")) imprimirCartasCoprop(u,anio); }}>🖨 Cartas para los sin registro</button>
    </div>}
    {invitar&&<InvitarCoprop showToast={showToast} onClose={()=>setInvitar(false)} alTerminar={cargar}/>}
    {seguir&&<SeguimientoCoprop data={data||[]} anio={anio} estado={estado} onAbrir={id=>setAbierto(id)}/>}
    {masivo&&<EnvioMasivoCoprop data={data||[]} estado={estado} showToast={showToast} onClose={()=>setMasivo(false)} alTerminar={cargar}/>}
    {excel&&<ExcelCoprop showToast={showToast} onClose={()=>setExcel(false)} alTerminar={cargar}/>}
    {!comite&&<details style={{...card,padding:"8px 12px",marginBottom:10}}>
      <summary style={{cursor:"pointer",fontSize:13,fontWeight:600,color:"#344054"}}>Herramientas</summary>
      <div style={{display:"flex",gap:6,flexWrap:"wrap",marginTop:8}}>{herr.map(([tx,fn,k])=><button key={tx} style={BS(true)} disabled={!!ocup} onClick={fn}>{ocup&&ocup===k?"⏳ ":""}{tx}</button>)}</div>
      <input ref={fileRef} type="file" accept=".csv" style={{display:"none"}} onChange={importar}/>
    </details>}
    {!vis.length?<div style={{...card,color:"#475467",textAlign:"center"}}>Sin resultados.</div>:
    <div style={{...card,padding:0,overflow:"hidden"}}>
      {vis.map((r,i)=>{ const b=CP_BADGE[estado(r)], d=r.datos||{};
        return(<div key={r.id} onClick={()=>setAbierto(r.id)} style={{display:"flex",alignItems:"center",gap:10,padding:"9px 14px",borderTop:i?"1px solid #F2F4F7":"none",cursor:"pointer",flexWrap:mob?"wrap":"nowrap"}}>
          <div style={{minWidth:150,fontSize:13}}><b>{r.direccion}</b> · {r.depto}</div>
          <div style={{flex:1,minWidth:140,fontSize:13,color:"#344054"}}>{d.prop_nombre||"—"}{!cpMail(r)&&<span title="Sin correo" style={{color:"#D92D20",marginLeft:6,fontSize:11}}>sin correo</span>}</div>
          <span style={{background:b[1],color:b[2],padding:"2px 9px",borderRadius:12,fontWeight:700,fontSize:11,whiteSpace:"nowrap"}}>{b[0]}</span>
          <span style={{fontSize:12,color:"#475467",minWidth:36}}>{r.anio||"—"}</span>
          <span style={{fontSize:12,color:(r.faltan||[]).length?"#b45309":"#059669",minWidth:90}}>{(r.faltan||[]).length?"Faltan "+r.faltan.length:"✓ Docs"}</span>
          {(()=>{ const e=estadoRevision(r), docs=(r.docs||[]).filter(x=>!esNC(x)), vistos=docs.filter(x=>x.estado==="validado"||x.estado==="rechazado").length;
            return <span title={(docs.length?vistos+" de "+docs.length+" documentos revisados":"Sin documentos")+(revFecha(r)?" · última revisión "+fmtFechaCorta(revFecha(r))+" por "+(r.revisadoPor||"administración"):"")}
              style={{fontSize:11,fontWeight:600,color:REV_TXT[e][1],minWidth:104,whiteSpace:"nowrap"}}>{REV_TXT[e][0]}{e==="revisada"&&revFecha(r)?" "+fmtFechaCorta(revFecha(r)):e==="pendiente"?" "+vistos+"/"+docs.length:""}</span>; })()}
          {r.carpetaUrl?<a href={r.carpetaUrl} target="_blank" rel="noreferrer" onClick={e=>e.stopPropagation()} title={"Carpeta en Drive ("+(r.archivosCarpeta??"?")+" archivos)"} style={{fontSize:16,textDecoration:"none",minWidth:22}}>📁</a>:<span style={{minWidth:22}}/>}
        </div>); })}
    </div>}
  </div>);
}

// Invita a un propietario nuevo: le llega por correo su enlace personal para registrar la unidad.
// Con "cambio" (venta), los datos del dueño anterior pasan al historial.
// Limpieza de archivos: primero cuenta (simulación), pide confirmación y luego los manda a la papelera de Drive
async function limpiarArchivosCoprop({tipo,id,showToast}){
  const nombre=tipo==="nc"?"marcados como \"no corresponde\"":"repetidos (mismo contenido subido más de una vez)";
  const prev=await cpPost("coprop_limpiar",{tipo,id,simular:true}); if(!prev.ok) throw new Error(prev.error);
  if(!prev.archivos){ showToast(tipo==="nc"?"No hay archivos marcados como \"no corresponde\"":"No se encontraron archivos repetidos","success"); return false; }
  if(!await confirmar("Se encontraron "+prev.archivos+" archivo(s) "+nombre+(id?"":" en "+prev.unidades+" unidad(es)")+(prev.pendientes?" (quedan unidades por revisar; repite después)":"")+".\n\n"+(prev.detalle||[]).join("\n")+"\n\nSe enviarán a la papelera de Drive (se pueden recuperar durante 30 días) y se quitarán del registro. ¿Eliminar?")) return false;
  const r=await cpPost("coprop_limpiar",{tipo,id}); if(!r.ok) throw new Error(r.error);
  showToast(r.archivos+" archivo(s) eliminados"+(r.sacadosDeCarpeta?" ("+r.sacadosDeCarpeta+" eran de otra cuenta: se sacaron de la carpeta)":"")+(r.errores?" · "+r.errores+" no se pudieron: "+(r.causas||[]).join(" | "):"")+(r.pendientes?" · quedan unidades: presiona de nuevo":""),r.errores?"error":"success");
  return true;
}

// Cartas para el buzón: una por unidad, con su enlace personal y un código QR (para quienes no tienen correo)
async function imprimirCartasCoprop(unidades,anio){
  const esc=t=>String(t||"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
  const w=window.open("","_blank"); if(!w){ alert("Permite las ventanas emergentes para imprimir las cartas"); return; }
  w.document.write("<p style='font-family:system-ui;padding:20px'>Preparando "+unidades.length+" cartas…</p>");
  const paginas=[];
  for(const r of unidades){
    const url=CP_URL_PUBLICO+"?t="+r.token;
    const qr=await QRCode.toDataURL(url,{margin:1,width:360,errorCorrectionLevel:"M"});
    const nom=(r.datos||{}).prop_nombre?nombrePropio(r.datos.prop_nombre):"Propietario(a)";
    paginas.push(`<section class="pg">
      <div class="enc"><b>Comunidad Edificio 12 Norte de Viña del Mar</b><span>Administración · ${esc(new Date().toLocaleDateString("es-CL",{day:"numeric",month:"long",year:"numeric"}))}</span></div>
      <div class="dest">Señor(a) <b>${esc(nom)}</b><br>${esc(r.direccion)} · Departamento <b>${esc(r.depto)}</b></div>
      <h1>Registro de Copropietarios ${anio}</h1>
      <p>Estimado(a) propietario(a):</p>
      <p>La Ley N° 21.442 de Copropiedad Inmobiliaria exige que la administración mantenga actualizado el Registro de Copropietarios con los datos de cada unidad, sus propietarios y ocupantes. Su departamento aún <b>no tiene su registro completo</b>.</p>
      <p>Le pedimos completarlo en línea (toma unos minutos) escaneando este código con la cámara de su celular o ingresando a la dirección indicada. Tenga a mano su cédula de identidad y el certificado de dominio de la unidad; si la unidad está arrendada, también el contrato de arriendo.</p>
      <div class="qr"><img src="${qr}" alt="Código QR"><div><b>Enlace personal de su unidad</b><br><span class="url">${esc(url)}</span><br><small>Este enlace es solo para su departamento; no lo comparta.</small></div></div>
      <p>Si tiene dudas o prefiere hacerlo en papel, escríbanos a <b>com12norte@gmail.com</b>.</p>
      <p class="firma">Atentamente,<br><b>Administración</b><br>Comunidad Edificio 12 Norte de Viña del Mar</p>
    </section>`);
  }
  w.document.open();
  w.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Cartas Registro de Copropietarios</title><style>
    body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#101828;background:#E4E7EC}
    .barra{position:sticky;top:0;background:#1E3A5F;color:#fff;padding:10px 16px;display:flex;gap:12px;align-items:center;font-size:14px}
    .barra button{background:#fff;color:#1E3A5F;border:0;border-radius:6px;padding:7px 14px;font-weight:700;cursor:pointer}
    .pg{background:#fff;width:190mm;min-height:270mm;margin:10mm auto;padding:14mm 16mm;box-sizing:border-box;font-size:11.5pt;line-height:1.55;page-break-after:always}
    .enc{display:flex;justify-content:space-between;border-bottom:2px solid #1E3A5F;padding-bottom:6px;color:#1E3A5F;font-size:10pt}
    .dest{margin:14mm 0 8mm;font-size:11pt} h1{font-size:15pt;color:#1E3A5F;margin:0 0 10px}
    .qr{display:flex;gap:16px;align-items:center;border:1.5px solid #D0D5DD;border-radius:10px;padding:12px;margin:14px 0}
    .qr img{width:42mm;height:42mm} .url{font-family:monospace;font-size:8.5pt;word-break:break-all} small{color:#475467}
    .firma{margin-top:14mm}
    @media print{body{background:#fff}.barra{display:none}.pg{margin:0;width:auto;min-height:auto}}
  </style></head><body><div class="barra">${unidades.length} cartas listas <button onclick="window.print()">🖨 Imprimir</button></div>${paginas.join("")}</body></html>`);
  w.document.close();
}

// Correos de una unidad (mismo criterio que el servidor): propietario/residente + dueños, arrendatarios y encargados del Excel
const correosUnidad=r=>{ const v=new Set(), d=r.datos||{}, ok=m=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(m);
  [d.prop_mail,d.res_mail].forEach(m=>{ m=String(m||"").trim().toLowerCase(); if(ok(m)) v.add(m); });
  (r.contactos||[]).forEach(c=>{ const m=String(c.correo||"").trim().toLowerCase(); if(ok(m)&&(/dueñ|propiet|arrend|encarg|resid/i.test(c.rol||"")||c.encargado)) v.add(m); });
  return [...v]; };
const fechaLargaIso=iso=>{ const [y,m,d]=String(iso).split("-"); return parseInt(d)+" de "+["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"][parseInt(m)-1]+" de "+y; };

// Seguimiento: a quién se le envió el correo y quién completó la actualización este año
function SeguimientoCoprop({data,anio,estado,onAbrir}){
  const [fil,setFil]=useState("todos");
  const filas=data.map(r=>{
    const env=(r.envios||[]).filter(e=>e.fecha).sort((a,b)=>String(a.fecha).localeCompare(String(b.fecha)));
    const ult=env[env.length-1];
    // Fecha del primer correo de la campaña masiva (o del primer aviso, si no hubo campaña)
    const camp=env.filter(e=>/^camp_/.test(e.tipo||"")), desde=String((camp[0]||env[0]||{}).fecha||"").slice(0,10);
    const fC=String(r.fechaEnvio||r.fechaValidacion||"").slice(0,10);
    // Solo cuenta como completado si lo hizo el mismo día del correo o después
    const completo=r.anio===anio&&["pendiente_revision","pendiente_documentos","aprobado"].includes(r.estado)&&(!desde||(!!fC&&fC>=desde));
    const fComp=completo?fC:"";
    return {r,avisos:env.length,ultAviso:ult?ult.fecha:"",nCorreos:ult&&ult.a?ult.a:(ult?1:0),plazo:ult&&ult.plazo?ult.plazo:"",completo,fComp:String(fComp).slice(0,10),
      aprobado:r.anio===anio&&r.estado==="aprobado",correos:correosUnidad(r)};
  }).sort((a,b)=>(a.r.direccion+a.r.depto).localeCompare(b.r.direccion+b.r.depto,"es",{numeric:true}));
  const n={avisados:filas.filter(f=>f.avisos).length,sinResp:filas.filter(f=>f.avisos&&!f.completo).length,completos:filas.filter(f=>f.completo).length,
    aprobados:filas.filter(f=>f.aprobado).length,noAvisados:filas.filter(f=>!f.avisos).length,sinCorreo:filas.filter(f=>!f.correos.length).length};
  const vis=filas.filter(f=>fil==="todos"||(fil==="avisados"&&f.avisos)||(fil==="sinresp"&&f.avisos&&!f.completo)||(fil==="completos"&&f.completo)||(fil==="noavisados"&&!f.avisos));
  const chip=(k,t,v,c)=><button key={k} onClick={()=>setFil(fil===k?"todos":k)} aria-pressed={fil===k} style={{textAlign:"left",background:fil===k?"#EEF2F7":"#fff",border:"1px solid "+(fil===k?"#1E3A5F":"#E4E7EC"),borderRadius:12,padding:"10px 12px",cursor:"pointer",fontFamily:"inherit"}}>
    <div style={{fontSize:22,fontWeight:700,color:"#101828"}}>{v}</div><div style={{fontSize:12,color:"#475467",display:"flex",alignItems:"center",gap:6}}><span style={{width:8,height:8,borderRadius:9,background:c}}/>{t}</div></button>;
  const exportar=()=>csvDescargar("seguimiento_registro_"+anio+".csv",[["Dirección","Depto","Propietario","Correos de la unidad","Avisos enviados","Último aviso","Correos en el último aviso","Plazo indicado","Completó "+anio,"Fecha en que completó","Aprobado","Estado"],
    ...vis.map(f=>[f.r.direccion,f.r.depto,(f.r.datos||{}).prop_nombre||"",f.correos.join(" "),f.avisos,f.ultAviso,f.nCorreos||"",f.plazo,f.completo?"Sí":"No",f.fComp,f.aprobado?"Sí":"No",CP_BADGE[estado(f.r)][0].replace(/^\S+\s/,"")])]);
  const td={padding:"9px 10px",borderBottom:"1px solid #EEF0F3",fontSize:13,verticalAlign:"top"}, th={...td,background:"#F8F9FB",fontSize:11,fontWeight:600,color:"#475467",textTransform:"uppercase",letterSpacing:".04em",textAlign:"left",whiteSpace:"nowrap"};
  return(<div style={{...card,padding:16}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:12}}>
      <div><div style={{fontWeight:700,fontSize:16}}>Seguimiento del registro {anio}</div>
        <div style={{fontSize:12,color:"#475467"}}>"Aviso enviado" = el correo salió desde el sistema (no se puede saber si lo abrieron). "Completó" cuenta solo lo enviado desde el día del correo.</div></div>
      <button style={BS(true)} onClick={exportar}>⬇️ Exportar esta vista (CSV)</button>
    </div>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:8,marginBottom:12}}>
      {chip("avisados","Recibieron aviso",n.avisados,"#2563EB")}{chip("sinresp","Avisados sin responder",n.sinResp,"#D92D20")}{chip("completos","Completaron "+anio,n.completos,"#12B76A")}
      {chip("noavisados","Sin aviso enviado",n.noAvisados,"#98A2B3")}
      <div style={{border:"1px dashed #D0D5DD",borderRadius:12,padding:"10px 12px"}}><div style={{fontSize:22,fontWeight:700}}>{n.aprobados}</div><div style={{fontSize:12,color:"#475467"}}>Aprobadas por ti</div></div>
      <div style={{border:"1px dashed #D0D5DD",borderRadius:12,padding:"10px 12px"}}><div style={{fontSize:22,fontWeight:700}}>{n.sinCorreo}</div><div style={{fontSize:12,color:"#475467"}}>Sin ningún correo</div></div>
    </div>
    <div style={{overflowX:"auto",border:"1px solid #E4E7EC",borderRadius:10}}>
      <table style={{width:"100%",borderCollapse:"collapse",minWidth:760}}>
        <thead><tr><th style={th}>Unidad</th><th style={th}>Propietario</th><th style={th}>Aviso enviado</th><th style={th}>¿Completó {anio}?</th><th style={th}>Estado</th></tr></thead>
        <tbody>{vis.map(f=><tr key={f.r.id} onClick={()=>onAbrir(f.r.id)} style={{cursor:"pointer"}}>
          <td style={{...td,fontWeight:600,whiteSpace:"nowrap"}}>{f.r.direccion} · {f.r.depto}</td>
          <td style={td}>{(f.r.datos||{}).prop_nombre||<span style={{color:"#98A2B3"}}>—</span>}{!f.correos.length&&<div style={{fontSize:11,color:"#B42318"}}>sin correo</div>}</td>
          <td style={td}>{f.avisos?<><b>{fmtFechaCorta(f.ultAviso)}</b><div style={{fontSize:11,color:"#475467"}}>{f.nCorreos} correo{f.nCorreos===1?"":"s"}{f.avisos>1?" · "+f.avisos+" avisos en total":""}{f.plazo?" · plazo "+fmtFechaCorta(f.plazo):""}</div></>:<span style={{color:"#98A2B3"}}>No enviado</span>}</td>
          <td style={td}>{f.completo?<><b style={{color:"#067647"}}>✓ Sí</b>{f.fComp&&<div style={{fontSize:11,color:"#475467"}}>el {fmtFechaCorta(f.fComp)}</div>}</>:<span style={{color:f.avisos?"#B42318":"#98A2B3",fontWeight:f.avisos?600:400}}>{f.avisos?"Aún no":"—"}</span>}</td>
          <td style={td}><span style={{background:CP_BADGE[estado(f.r)][1],color:CP_BADGE[estado(f.r)][2],padding:"2px 9px",borderRadius:12,fontWeight:700,fontSize:11,whiteSpace:"nowrap"}}>{CP_BADGE[estado(f.r)][0]}</span></td>
        </tr>)}</tbody>
      </table>
    </div>
    {!vis.length&&<div style={{textAlign:"center",color:"#475467",padding:16,fontSize:13}}>No hay unidades en esta vista.</div>}
  </div>);
}

// Envío masivo con fecha límite: vista previa del correo, a quiénes llega y cuántos correos son
function EnvioMasivoCoprop({data,estado,showToast,onClose,alTerminar}){
  const en30=hoyISO(new Date(Date.now()+30*864e5));
  const [plazo,setPlazo]=useState(en30), [destino,setDestino]=useState("pendientes"), [env,setEnv]=useState(false);
  const elegidas=data.filter(r=>destino==="todas"||!(estado(r)==="vigente"&&!(r.faltan||[]).length));
  const conCorreo=elegidas.filter(r=>correosUnidad(r).length), nCorreos=conCorreo.reduce((a,r)=>a+correosUnidad(r).length,0);
  const dias=Math.max(1,Math.ceil(nCorreos/70));
  const enviar=async()=>{
    if(!plazo||plazo<=hoyISO()){ showToast("La fecha límite debe ser posterior a hoy","error"); return; }
    if(!await confirmar("Se enviará el correo a "+conCorreo.length+" unidades ("+nCorreos+" correos) con plazo hasta el "+fechaLargaIso(plazo)+". Salen hasta 70 por día"+(dias>1?" (unos "+dias+" días en total)":"")+". Una vez enviado no se puede deshacer. ¿Enviar?")) return;
    setEnv(true);
    try{ const r=await cpPost("coprop_campana",{plazo,destino}); if(!r.ok) throw new Error(r.error);
      showToast("Enviado hoy a "+r.enviados+" unidades ("+r.correos+" correos)"+(r.pendientes?" · "+r.pendientes+" salen los próximos días":"")+(r.sinCorreo?" · "+r.sinCorreo+" sin correo":""),"success"); alTerminar(); onClose();
    }catch(e){ showToast("No se pudo enviar: "+e.message,"error"); }
    setEnv(false); };
  const ej=conCorreo[0]||elegidas[0]||{direccion:"[Dirección]",depto:"[Depto]"};
  return(<Ventana titulo="📣 Envío masivo — Registro de Copropietarios" onClose={onClose} pie={<><button style={BS(true)} onClick={onClose}>Cancelar</button><button style={BP(true)} disabled={env||!conCorreo.length} onClick={enviar}>{env?"Enviando…":"Enviar a "+conCorreo.length+" unidades"}</button></>}>
    <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:12,marginBottom:12}}>
      <div><label style={lbl} htmlFor="plazo-masivo">Fecha límite *</label><input id="plazo-masivo" type="date" style={inp} value={plazo} onChange={e=>setPlazo(e.target.value)}/></div>
      <div><label style={lbl} htmlFor="dest-masivo">Enviar a</label><select id="dest-masivo" style={sel} value={destino} onChange={e=>setDestino(e.target.value)}>
        <option value="pendientes">Solo unidades pendientes (no al día o con documentos faltantes)</option><option value="todas">Todas las unidades</option></select></div>
    </div>
    <div style={{...alrt("info")}}>{conCorreo.length} unidades con correo · {nCorreos} correos{elegidas.length-conCorreo.length?" · "+(elegidas.length-conCorreo.length)+" unidades sin correo (usa las cartas con QR)":""}{dias>1?" · se envía en unos "+dias+" días (70 por día)":""}</div>
    <div style={{fontSize:11,fontWeight:700,color:"#475467",textTransform:"uppercase",letterSpacing:".05em",margin:"6px 0"}}>Vista previa (unidad {ej.direccion} {ej.depto})</div>
    <div style={{border:"1px solid #E4E7EC",borderRadius:10,padding:14,fontSize:13,lineHeight:1.55,color:"#344054",whiteSpace:"pre-line",maxHeight:300,overflowY:"auto",background:"#F8F9FB"}}>
      <b>Asunto: Registro de Copropietarios: documentación requerida (plazo {fechaLargaIso(plazo)})</b>{"\n\n"}
      {"Estimado(a) Copropietario(a):\n\nReciba un cordial saludo.\n\nEl motivo de este correo es solicitar la documentación para el Registro de Copropietarios de su unidad ("+ej.direccion+", departamento "+ej.depto+"). Para ello, le pedimos amablemente que nos proporcione la siguiente documentación a más tardar el "+fechaLargaIso(plazo)+":\n\n • Certificado de dominio vigente de su unidad.\n • Copia de la cédula de identidad del o los propietarios.\n\nEn caso de que la unidad esté arrendada, se acredita acompañando los siguientes documentos (ambos son requeridos):\n\n • Copia simple del contrato de arrendamiento vigente y/o declaración del copropietario (arrendador).\n • Copia de la cédula de identidad del arrendatario y del arrendador.\n\nPuede completar o actualizar los datos de su unidad y adjuntar los documentos en el siguiente enlace personal:\n[enlace personal de la unidad]\n\n(Si a la unidad le faltan documentos, se indican aquí.)\n\nLe recordamos que la Ley N° 21.442 de Copropiedad Inmobiliaria, en su artículo 5°, establece lo siguiente: \"Todo copropietario deberá incorporarse en el registro de copropietarios a que se refiere el artículo 9° …\"\n\nAgradecemos su pronta respuesta y el envío de la documentación solicitada. Su colaboración es fundamental para postular a los concursos del SERVIU (arreglo de techumbre y espacios comunes) y para la elaboración del Plan de Emergencia y Evacuación.\n\nAtentamente,\nComunidad Edificio 12 Norte de Viña del Mar"}
    </div>
  </Ventana>);
}

// Carga el Excel de residentes (Unidad, Nombre y apellido, Rol, Correo, Teléfono, RUT, Prorrateo, Encargado) y complementa el registro
function ExcelCoprop({showToast,onClose,alTerminar}){
  const [filas,setFilas]=useState(null), [err,setErr]=useState(""), [env,setEnv]=useState(false), [res,setRes]=useState(null);
  const leer=async e=>{ const f=e.target.files[0]; e.target.value=""; if(!f) return; setErr(""); setRes(null);
    try{ const rows=await readXlsxFile(f);
      const h=rows.findIndex(r=>r.some(c=>String(c||"").trim()==="Unidad")); if(h<0) throw new Error("No encontré la columna \"Unidad\"");
      const H=rows[h].map(c=>String(c||"").trim()), col=n=>H.findIndex(x=>x.toLowerCase().startsWith(n));
      const ci={u:col("unidad"),p:col("prorrateo"),n:col("nombre"),r:col("rol"),e:col("encargado"),c:col("correo"),t:col("tel"),rut:col("rut")};
      const out=[]; rows.slice(h+1).forEach(r=>{ const u=String(r[ci.u]||"").trim(); if(!u) return; const m=u.match(/^(.*?\d{4})\s+([A-Za-z]+\s*\d*)$/);
        out.push({unidad:u,direccion:m?m[1].replace(/\b\w/g,x=>x.toUpperCase()):"",depto:m?m[2].replace(/\s/g,"").toUpperCase():"",nombre:r[ci.n]||"",rol:r[ci.r]||"",correo:r[ci.c]||"",telefono:String(r[ci.t]||""),rut:String(r[ci.rut]||""),prorrateo:r[ci.p]||"",encargado:r[ci.e]||""}); });
      setFilas(out);
    }catch(ex){ setErr("No se pudo leer el Excel: "+ex.message); setFilas(null); } };
  const enviar=async()=>{ setEnv(true);
    try{ const x=await cpPost("coprop_complementar",{filas}); if(!x.ok) throw new Error(x.error); setRes(x); showToast("Registro complementado","success"); alTerminar(); }
    catch(e){ showToast("No se pudo cargar: "+e.message,"error"); } setEnv(false); };
  const unidades=filas?new Set(filas.filter(f=>f.depto).map(f=>f.direccion+"|"+f.depto)).size:0, malas=filas?filas.filter(f=>!f.depto):[];
  return(<Ventana titulo="📥 Complementar desde Excel" onClose={onClose} pie={<><button style={BS(true)} onClick={onClose}>{res?"Cerrar":"Cancelar"}</button>{!res&&<button style={BP(true)} disabled={env||!filas||!filas.length} onClick={enviar}>{env?"Cargando…":"Cargar al registro"}</button>}</>}>
    <div style={{fontSize:13,color:"#475467",marginBottom:12,lineHeight:1.5}}>Sube el Excel de residentes (columnas Unidad, Nombre y apellido, Rol, Correo, Teléfono, RUT, Prorrateo, Encargado). Solo se llenan los campos <b>vacíos</b>: lo que el propietario ya registró no se toca. Todas las personas quedan como contactos de su unidad.</div>
    <input type="file" accept=".xlsx" onChange={leer} style={{marginBottom:12}}/>
    {err&&<div style={alrt("error")}>{err}</div>}
    {filas&&!res&&<div style={alrt("info")}>{filas.length} filas · {unidades} unidades{malas.length?" · "+malas.length+" filas sin unidad reconocible (se omiten)":""}</div>}
    {res&&<div style={alrt("success")}>Listo: {res.unidades} unidades complementadas ({res.nuevas} nuevas en el registro), {res.camposLlenados} datos que faltaban se completaron y {res.contactos} contactos quedaron guardados.</div>}
  </Ventana>);
}

function InvitarCoprop({unidad,cambio,showToast,onClose,alTerminar}){
  const [f,setF]=useState({dir:"",depto:"",nombre:"",email:""}), [env,setEnv]=useState(false);
  const set=(k,v)=>setF(x=>({...x,[k]:v}));
  const enviar=async()=>{
    if(!unidad&&(!f.dir||!f.depto)){ showToast("Elige dirección y departamento","error"); return; }
    if(!emailValido(f.email)){ showToast("Correo no válido","error"); return; }
    if(cambio&&!await confirmar("Los datos del propietario actual pasan al historial y su enlace deja de funcionar. ¿Continuar?")) return;
    setEnv(true);
    try{ const x=await cpPost("coprop_invitar",{id:unidad?.id,direccion:f.dir,depto:f.depto,nombre:f.nombre.trim(),email:f.email.trim(),cambioPropietario:!!cambio});
      if(!x.ok) throw new Error(x.error); showToast("Invitación enviada a "+f.email.trim(),"success"); alTerminar(); onClose();
    }catch(e){ showToast("No se pudo enviar: "+e.message,"error"); }
    setEnv(false); };
  return(<Ventana titulo={cambio?"Cambio de propietario — "+unidad.direccion+" "+unidad.depto:unidad?"Invitar a registrarse — "+unidad.direccion+" "+unidad.depto:"Invitar propietario nuevo"} onClose={onClose}
    pie={<><button style={BS(true)} onClick={onClose}>Cancelar</button><button style={BP(true)} disabled={env} onClick={enviar}>{env?"Enviando…":"✉ Enviar invitación"}</button></>}>
    <div style={{fontSize:12,color:"#475467",marginBottom:10}}>{cambio?"Úsalo cuando la unidad se vendió. El nuevo dueño recibe su enlace personal y completa el registro desde cero.":"Le llega un correo con su enlace personal para registrar los datos de la unidad y subir los documentos."}</div>
    <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
      {!unidad&&<><div><label style={lbl}>Dirección *</label><select style={sel} value={f.dir} onChange={e=>set("dir",e.target.value)}><option value="">Seleccione…</option>{DIRECCIONES_ED.map(d=><option key={d}>{d}</option>)}</select></div>
        <div><label style={lbl}>Departamento *</label><select style={sel} value={f.depto} onChange={e=>set("depto",e.target.value)}><option value="">Seleccione…</option>{DEPTOS_ED.map(d=><option key={d}>{d}</option>)}</select></div></>}
      <div><label style={lbl}>Nombre del propietario</label><input style={inp} value={f.nombre} onChange={e=>set("nombre",e.target.value)} placeholder="Opcional"/></div>
      <div><label style={lbl}>Correo *</label><input type="email" style={inp} value={f.email} onChange={e=>set("email",e.target.value)} placeholder="propietario@correo.com"/></div>
    </div>
  </Ventana>);
}

// Datos de la inscripción en el Conservador (leídos del certificado de dominio; se pueden corregir)
function InscripcionCoprop({r,cargar,showToast}){
  const vacia={fojas:"",numero:"",anio:"",conservador:"",fechaCertificado:"",titular:""};
  const conNombre=x=>({...x,titular:nombrePropio(x.titular)});
  const [i,setI]=useState(conNombre({...vacia,...(r.inscripcion||{})})), [ocup,setOcup]=useState(""), [cambio,setCambio]=useState(false);
  const set=(k,v)=>{ if(["fojas","numero","anio"].includes(k)) v=soloNum(v).slice(0,k==="anio"?4:7); setI(x=>({...x,[k]:v})); setCambio(true); };
  const tieneCert=(r.docs||[]).some(x=>x.tipo==="dominio"&&x.estado!=="rechazado");
  const leer=async()=>{ setOcup("leer"); showToast("Leyendo el certificado… puede tardar unos segundos","info");
    try{ const x=await cpPost("coprop_leerdominio",{id:r.id,forzar:true}); if(!x.ok) throw new Error(x.error);
      if(x.fallos&&x.fallos.length) throw new Error(x.fallos[0]);
      if(!x.leidos) throw new Error(x.sinCertificado?"No hay certificado de dominio clasificado en esta unidad":"No se pudo leer");
      setI(conNombre({...vacia,...(x.inscripcion||{})})); setCambio(!!(x.inscripcion||{}).titular&&nombrePropio(x.inscripcion.titular)!==x.inscripcion.titular);
      const n=["fojas","numero","anio","conservador","fechaCertificado"].filter(k=>(x.inscripcion||{})[k]).length;
      showToast(n?"Leído: se encontraron "+n+" de 5 datos. Revísalos":"No se reconocieron datos; complétalos a mano",n?"success":"error"); cargar();
    }catch(e){ showToast("No se pudo leer: "+e.message,"error"); } setOcup(""); };
  const guardar=async()=>{ setOcup("guardar");
    try{ const x=await cpPost("coprop_inscripcion",{id:r.id,inscripcion:conNombre(i)}); if(!x.ok) throw new Error(x.error); showToast("Inscripción guardada","success"); setCambio(false); cargar(); }
    catch(e){ showToast("No se pudo guardar: "+e.message,"error"); } setOcup(""); };
  const c=(k,l,ph,w)=><div style={{gridColumn:w?"1/-1":"auto"}}><label style={lbl}>{l}</label><input style={{...inp,padding:"6px 8px"}} value={i[k]||""} onChange={e=>set(k,e.target.value)} onBlur={k==="titular"?()=>setI(x=>conNombre(x)):undefined} onPaste={k==="titular"?e=>{ e.preventDefault(); set(k,nombrePropio(e.clipboardData.getData("text"))); }:undefined} placeholder={ph}/></div>;
  return(<div style={{border:"1px solid #E4E7EC",borderRadius:8,padding:10,background:"#F9FAFB"}}>
    <div style={{display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:8}}>
      {c("fojas","Fojas","Ej: 4521")}{c("numero","Número","Ej: 5233")}{c("anio","Año","Ej: 2018")}
      {c("conservador","Conservador de Bienes Raíces de","Ej: Viña del Mar",true)}
      {c("titular","Titular según certificado","Nombre",true)}
      <div><label style={lbl}>Fecha del certificado</label><input type="date" style={{...inp,padding:"6px 8px"}} value={i.fechaCertificado||""} onChange={e=>set("fechaCertificado",e.target.value)}/></div>
    </div>
    {textoInscripcion(i)&&<div style={{display:"flex",alignItems:"center",gap:8,marginTop:8,background:"#fff",border:"1px solid #D0D5DD",borderRadius:6,padding:"6px 10px"}}>
      <b style={{fontSize:13,letterSpacing:.2}}>{textoInscripcion(i)}</b>
      <button style={{...BS(true),marginLeft:"auto"}} onClick={()=>copiarTexto(textoInscripcion(i),()=>showToast("Copiado: "+textoInscripcion(i),"success"))}>📋 Copiar para buscar</button>
    </div>}
    <div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center",marginTop:8}}>
      <button style={BS(true)} disabled={!!ocup||!tieneCert} title={tieneCert?"":"Primero clasifica un documento como Certificado de dominio"} onClick={leer}>{ocup==="leer"?"⏳ Leyendo…":"📄 Leer del certificado"}</button>
      <button style={BP(true)} disabled={!!ocup||!cambio} onClick={guardar}>{ocup==="guardar"?"Guardando…":"Guardar"}</button>
      <span style={{fontSize:11,color:"#667085"}}>{r.inscripcion?.editadoAMano?"Corregido a mano el "+r.inscripcion.editadoEl:r.inscripcion?.leidoDe?"Leído de "+r.inscripcion.leidoDe+" el "+r.inscripcion.leidoEl:"Sin leer todavía"}</span>
    </div>
    {i.titular&&(r.datos||{}).prop_nombre&&!String((r.datos||{}).prop_nombre).toLowerCase().split(" ").filter(w=>w.length>2).some(w=>String(i.titular).toLowerCase().includes(w))&&
      <div style={{...alrt("warning"),marginTop:8}}>El titular del certificado ({nombrePropio(i.titular)}) no coincide con el propietario registrado ({nombrePropio(r.datos.prop_nombre)}). Para avisarle, marca el motivo <b>"Titular no coincide"</b> y presiona Devolver.</div>}
  </div>);
}

const etqCampoCp=k=>k==="contactos"?"Contactos":((CP_ETIQ.find(x=>x[0]===k)||[])[1]&&(CP_ETIQ.slice(0,CP_ETIQ.findIndex(x=>x[0]===k)).reverse().find(x=>x[1]===null)||[""])[0]+" · "+CP_ETIQ.find(x=>x[0]===k)[1])||k;
// ── Todo lo de una unidad: estacionamiento, controles, incidencias y permisos ──
const ESTADO_PERM={recibida:["Por revisar","#B54708","#FFFAEB"],autorizada:["Autorizado","#067647","#ECFDF3"],rechazada:["Rechazado","#B42318","#FEF3F2"],anulada:["Anulado","#475467","#F2F4F7"]};
const TIPO_PERM={mudanza:"🚚 Mudanza",obra:"🛠️ Obra",servicio:"📡 Instalación de servicios"};
function useVinculosUnidad(r,reqs,comite){
  const [srv,setSrv]=useState(null), [ctrl,setCtrl]=useState(null);
  useEffect(()=>{ let vivo=true; setSrv(null); setCtrl(null);
    (async()=>{ try{ const t=fbAuth.currentUser?await fbAuth.currentUser.getIdToken():""; let estacs=[]; try{ estacs=estacsDeUnidad(r.direccion,r.depto); }catch(_){ /* sin mapa de estacionamientos */ }
      const j=await (await fetch("/api/permisos",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({accion:"ficha_unidad",idToken:t,direccion:r.direccion,depto:r.depto,estacs})})).json();
      if(vivo) setSrv(j.ok?j:{error:j.error||"No disponible"}); }catch(e){ if(vivo) setSrv({error:e.message}); } })();
    if(!comite) Promise.all([gasListar("Listado").catch(()=>[]),gasListar("Controles").catch(()=>[])]).then(([l,c])=>{ if(!vivo) return;
      const misma=(d,p)=>numDir(d)===numDir(r.direccion)&&String(p||"").toUpperCase().trim()===String(r.depto||"").toUpperCase().trim();
      setCtrl({vig:l.filter(x=>misma(x.dir,x.depto)&&(x.estado||"Vigente")==="Vigente"),sols:c.filter(x=>misma(x.dir,x.depto)&&!["entregado","rechazado"].includes(x.estado))}); });
    return ()=>{vivo=false;}; },[r.id]);
  const incs=(reqs||[]).filter(q=>numDir(q.tower)===numDir(r.direccion)&&String(q.unit||"").toUpperCase()===String(r.depto||"").toUpperCase())
    .sort((a,b)=>String(b.createdAt||b.date||"").localeCompare(String(a.createdAt||a.date||"")));
  return {srv,ctrl,incs,abiertas:incs.filter(q=>!["Cerrada","Rechazada","Resuelta"].includes(q.status))};
}
function ResumenUnidad({v}){
  const s=v.srv, chips=[];
  if(s&&!s.error){ const e=s.estac.filter(x=>x.propio); chips.push(e.length?["🚗 Estac. "+e.map(x=>x.id).join(", "),"#175CD3","#EFF8FF"]:["🚗 Sin estacionamiento","#475467","#F2F4F7"]);
    const pv=s.estac.find(x=>x.prestamo&&x.prestamo.hasta&&x.prestamo.hasta<hoyISO()); if(pv) chips.push(["⏰ Préstamo vencido","#B42318","#FEF3F2"]);
    const pr=s.permisos.filter(p=>p.estado==="recibida").length; if(pr) chips.push(["📝 "+pr+" permiso(s) por revisar","#B54708","#FFFAEB"]);
    const mu=(s.multas||[]).filter(m=>!["anulada","cargada"].includes(m.estado)).length; if(mu) chips.push(["⚠️ "+mu+" multa(s)","#B42318","#FEF3F2"]); }
  if(v.ctrl) chips.push([v.ctrl.vig.length?"📡 "+v.ctrl.vig.length+" control(es)":"📡 Sin controles","#344054","#F2F4F7"]);
  chips.push(v.abiertas.length?["🛠️ "+v.abiertas.length+" incidencia(s) abierta(s)","#B54708","#FFFAEB"]:["🛠️ Sin incidencias abiertas","#067647","#ECFDF3"]);
  return(<div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:12}}>{!s&&<span style={{fontSize:12,color:"#667085"}}>Cargando resumen…</span>}{chips.map(([t,c,b],i)=><span key={i} style={{padding:"4px 10px",borderRadius:99,fontSize:12,fontWeight:600,color:c,background:b}}>{t}</span>)}</div>);
}
function VinculosUnidad({v,comite}){
  const [todo,setTodo]=useState({});
  const caja=(k,titulo,hay,cont,vacio)=>(<div style={{border:"1px solid #E4E7EC",borderRadius:12,padding:"10px 12px",marginBottom:10,background:"#fff"}}>
    <div style={{display:"flex",alignItems:"center",gap:6,marginBottom:hay?6:0}}><b style={{fontSize:14,color:"#101828",flex:1}}>{titulo}</b></div>
    {hay===null?<div style={{fontSize:12,color:"#667085"}}>Cargando…</div>:hay?cont:<div style={{fontSize:12,color:"#667085"}}>{vacio}</div>}</div>);
  const mas=(k,n,lim)=>n>lim&&<button onClick={()=>setTodo(t=>({...t,[k]:!t[k]}))} style={{background:"none",border:"none",color:"#175CD3",fontSize:12,cursor:"pointer",padding:"4px 0"}}>{todo[k]?"Ver menos":"Ver todo ("+n+")"}</button>;
  const fila=(a,b,c)=><div style={{display:"flex",gap:8,alignItems:"center",fontSize:13,padding:"4px 0",borderTop:"1px dashed #EAECF0",flexWrap:"wrap"}}><span style={{flex:1,minWidth:140}}>{a}</span>{b}{c&&<span style={{fontSize:12,color:"#667085"}}>{c}</span>}</div>;
  const s=v.srv, err=s&&s.error;
  const est=s&&!err?s.estac:[], per=s&&!err?s.permisos:[], mul=s&&!err?(s.multas||[]):[];
  const perVis=todo.per?per:per.filter(p=>p.estado==="recibida"||(p.hasta||p.desde||"")>=hoyISO()||String(p.creado).slice(0,7)>=hoyISO().slice(0,7)).slice(0,5);
  const incVis=todo.inc?v.incs:(v.abiertas.length?v.abiertas:v.incs.slice(0,3));
  const fCorta=x=>x?String(x).slice(0,10).split("-").reverse().join("-"):"";
  return(<div>
    {err&&<div style={{...alrt("warning"),marginBottom:10}}>No se pudo cargar estacionamiento y permisos: {s.error}</div>}
    {caja("est","🚗 Estacionamiento",s?(err?false:est.length>0):null,<>{est.map(x=><div key={x.id} style={{fontSize:13,padding:"4px 0",borderTop:"1px dashed #EAECF0"}}>
      <b>N° {x.id}</b>{!x.propio&&<span style={bdg("#6941C6","#F4F3FF")}>Prestado a esta unidad</span>} <span style={{color:"#475467"}}>{x.estado==="aprobado"?"· registro aprobado":x.estado?"· registro "+x.estado:""}</span>
      <div style={{color:"#344054",marginTop:2}}>{(x.vehiculos.length?x.vehiculos.map(w=>[w.patente,w.marca,w.color].filter(Boolean).join(" ")):x.patentes).join(" · ")||"Sin patentes registradas"}</div>
      {x.prestamo&&x.propio&&<div style={{fontSize:12,color:x.prestamo.hasta&&x.prestamo.hasta<hoyISO()?"#B42318":"#475467"}}>Cedido a {x.prestamo.a||"—"} · {x.prestamo.estado}{x.prestamo.hasta?" · vence "+fCorta(x.prestamo.hasta):""}</div>}
    </div>)}</>,"Sin estacionamiento registrado para esta unidad.")}
    {!comite&&caja("ctrl","📡 Controles remotos",v.ctrl?(v.ctrl.vig.length+v.ctrl.sols.length>0):null,<>
      {v.ctrl&&v.ctrl.vig.map(c=>fila("Control N° "+c.n,null,c.fecha?"entregado "+c.fecha:""))}
      {v.ctrl&&v.ctrl.sols.map(c=>fila(c.id+" · "+tipoSolTxt(c),<span style={bdg("#B54708","#FFFAEB")}>{(ESTADOS_SOL[c.estado]||["",c.estado])[1]}</span>,null))}</>,"Sin controles registrados.")}
    {caja("inc","🛠️ Incidencias",v.incs.length>0,<>{incVis.map(q=>fila((q.code||"")+" · "+(q.title||q.category||"Incidencia"),<span style={bdg(["Cerrada","Resuelta"].includes(q.status)?"#067647":"#B54708",["Cerrada","Resuelta"].includes(q.status)?"#ECFDF3":"#FFFAEB")}>{q.status}</span>,fCorta(q.createdAt||q.date)))}{mas("inc",v.incs.length,incVis.length)}</>,"Sin incidencias de esta unidad.")}
    {caja("per","📝 Permisos",s?(err?false:per.length>0):null,<>{perVis.length?perVis.map(p=>{ const e=ESTADO_PERM[p.estado]||[p.estado,"#475467","#F2F4F7"]; return fila((TIPO_PERM[p.tipo]||p.tipo)+(p.codigo?" · "+p.codigo:""),<span style={bdg(e[1],e[2])}>{e[0]}</span>,p.desde?fCorta(p.desde)+(p.hasta&&p.hasta!==p.desde?" al "+fCorta(p.hasta):""):fCorta(p.creado)); }):<div style={{fontSize:12,color:"#667085"}}>Nada pendiente ni reciente.</div>}
      {mul.length>0&&<div style={{marginTop:6,fontSize:13,color:"#B42318"}}>⚠️ Multas: {mul.map(m=>(m.gravedad||"multa")+" ("+(m.estado||"registrada")+")").join(", ")}</div>}
      {mas("per",per.length,perVis.length)}</>,"Sin permisos de esta unidad.")}
  </div>);
}
// Ficha en dos columnas (en pantallas angostas, una)
if(typeof document!=="undefined"&&!document.getElementById("ca-ficha-css")){ const s=document.createElement("style"); s.id="ca-ficha-css";
  s.textContent=".ca-ficha2{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:24px;align-items:start}.ca-ficha2>.ca-col+.ca-col{border-left:1px solid #E4E7EC;padding-left:24px}@media (max-width:1000px){.ca-ficha2{grid-template-columns:1fr}.ca-ficha2>.ca-col+.ca-col{border-left:none;padding-left:0}}"; document.head.appendChild(s); }
// Roles de los contactos de una unidad (los del Excel antiguo "Dueño" se muestran como "Propietario")
const ROLES_CONTACTO=["Propietario","Residente principal","Arrendatario","Cónyuge","Familiar","Corredor / encargado","Otro"];
const rolContacto=r=>{ const s=String(r||"").trim(); return /^dueñ/i.test(s)?"Propietario":/^propiet/i.test(s)?"Propietario":s; };
function EditarCoprop({r,showToast,alGuardar}){
  const d0=r.datos||{};
  const [d,setD]=useState(()=>Object.fromEntries(CP_ETIQ.filter(x=>x[1]!==null).map(([k])=>[k,d0[k]==null?"":String(d0[k])])));
  const [cs,setCs]=useState(()=>(r.contactos||[]).map(c=>({nombre:c.nombre||"",rol:rolContacto(c.rol),correo:c.correo||"",telefono:c.telefono||"",rut:c.rut||"",encargado:!!c.encargado})));
  const [env,setEnv]=useState(false);
  const setC=(i,k,v)=>setCs(l=>l.map((c,j)=>j===i?{...c,[k]:v}:c));
  const guardar=async()=>{
    const malos=Object.entries(d).filter(([k,v])=>v.trim()&&((/_mail$/.test(k)&&!emailValido(v))||(/_rut$/.test(k)&&!rutValido(v)))).map(([k])=>etqCampoCp(k));
    cs.forEach((c,i)=>{ if(c.correo.trim()&&!emailValido(c.correo)) malos.push("Correo del contacto "+(i+1)); });
    if(malos.length){ showToast("Revisa: "+malos.join(", "),"error"); return; }
    const cambiados=Object.fromEntries(Object.entries(d).filter(([k,v])=>v.trim()!==(d0[k]==null?"":String(d0[k]))));
    setEnv(true);
    try{ const x=await cpPost("coprop_editar",{id:r.id,datos:cambiados,contactos:cs}); if(!x.ok) throw new Error(x.error);
      showToast(x.cambios?x.cambios+" cambio(s) guardado(s)":"No había cambios","success"); await alGuardar(); }
    catch(e){ showToast("No se pudo guardar: "+e.message,"error"); }
    setEnv(false);
  };
  const tit=t=><div style={{gridColumn:"1/-1",fontWeight:700,color:"#1E3A5F",fontSize:13,marginTop:10}}>{t}</div>;
  return(<div style={{border:"1px solid #C7D7FE",background:"#F5F8FF",borderRadius:10,padding:12,margin:"6px 0 10px"}}>
    <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(200px,1fr))",gap:8}}>
      {CP_ETIQ.map(([k,l])=>l===null?<div key={k} style={{gridColumn:"1/-1"}}>{tit(k)}</div>:
        <div key={k}><label style={{...lbl,fontSize:11}}>{l}</label><input style={{...inp,minHeight:34,padding:"6px 10px",fontSize:13}} value={d[k]} onChange={e=>{ const v=/_rut$/.test(k)?rutFormato(e.target.value):e.target.value; setD(p=>({...p,[k]:v})); }}/></div>)}
    </div>
    {tit("Contactos de la unidad")}
    {cs.map((c,i)=><div key={i} style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr)) auto",gap:6,alignItems:"center",marginTop:6}}>
      <input style={{...inp,minHeight:32,padding:"5px 8px",fontSize:12}} value={c.nombre} onChange={e=>setC(i,"nombre",e.target.value)} placeholder="Nombre"/>
      <select style={{...sel,minHeight:32,padding:"5px 8px",fontSize:12}} value={rolContacto(c.rol)} onChange={e=>setC(i,"rol",e.target.value)}><option value="">Rol…</option>{[...new Set([...ROLES_CONTACTO,rolContacto(c.rol)].filter(Boolean))].map(x=><option key={x}>{x}</option>)}</select>
      <input style={{...inp,minHeight:32,padding:"5px 8px",fontSize:12}} value={c.correo} onChange={e=>setC(i,"correo",e.target.value)} placeholder="Correo"/>
      <input style={{...inp,minHeight:32,padding:"5px 8px",fontSize:12}} value={c.telefono} onChange={e=>setC(i,"telefono",e.target.value)} placeholder="Teléfono"/>
      <button style={BG(true)} title="Quitar contacto" onClick={()=>setCs(l=>l.filter((_,j)=>j!==i))}>✕</button></div>)}
    <button style={{...BS(true),marginTop:8}} onClick={()=>setCs(l=>[...l,{nombre:"",rol:"",correo:"",telefono:"",rut:"",encargado:false}])}>＋ Agregar contacto</button>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,marginTop:12,flexWrap:"wrap"}}>
      <span style={{fontSize:11,color:"#475467"}}>El cambio queda registrado con tu nombre, la fecha y el valor anterior.</span>
      <button style={BP(true)} disabled={env} onClick={guardar}>{env?"Guardando…":"Guardar cambios"}</button>
    </div>
  </div>);
}
function FichaCoprop({r,estado,cargar,showToast,onClose,parche,encolar,guardando=0,comite=false,reqs=[]}){
  const vinc=useVinculosUnidad(r,reqs,comite);
  const [editar,setEditar]=useState(false);
  const ctxM={titular:nombrePropio((r?.inscripcion||{}).titular||""),prop:nombrePropio((r?.datos||{}).prop_nombre||"")};
  const [motivo,setMotivo]=useState(""), [mSel,setMSel]=useState([]), [nota,setNota]=useState(""), [ocup,setOcup]=useState(false), [tipos,setTipos]=useState({}), [inv,setInv]=useState(null), [verNC,setVerNC]=useState(false);
  if(!r) return null;
  const d=r.datos||{}, b=CP_BADGE[estado(r)];
  const hacer=async(fn)=>{ setOcup(true); try{ await fn(); }catch(e){ showToast("Error: "+e.message,"error"); } setOcup(false); };
  const validar=dec=>{ if(dec==="devuelto"&&!motivo.trim()){ showToast("Escribe el motivo de la devolución","error"); return; }
    hacer(async()=>{ const x=await cpPost("coprop_validar",{id:r.id,decision:dec,motivo:motivo.trim()}); if(!x.ok) throw new Error(x.error);
      showToast((dec==="aprobado"?"Aprobado":"Devuelto")+(x.correoEnviado?" · correo enviado":" · sin correo registrado"),"success"); await cargar(); onClose(); }); };
  const recordar=()=>hacer(async()=>{ const x=await cpPost("coprop_recordar",{ids:[r.id]}); if(!x.ok) throw new Error(x.error); showToast(x.enviados?"Link reenviado":"No se envió (sin correo)",x.enviados?"success":"error"); });
  // Cambia un documento al instante en pantalla y deja el guardado en la cola
  const cambiarDoc=(i,campos,msg)=>{
    parche(r.id,u=>({...u,docs:(u.docs||[]).map((x,k)=>k===i?{...x,...campos,fechaValidacion:campos.estado&&campos.estado!=="pendiente"?hoyISO():x.fechaValidacion}:x),revisadoEl:campos.estado?new Date().toISOString():u.revisadoEl}));
    encolar("coprop_docvalidar",{id:r.id,idx:i,tipo:campos.tipo??r.docs[i].tipo,estado:campos.estado===undefined?null:campos.estado,motivo:campos.motivo||""});
    if(msg) showToast(msg,"success"); };
  const noCorresponde=i=>cambiarDoc(i,{tipo:"otro",estado:"rechazado",motivo:MOTIVO_NC},"Marcado como \"no corresponde\"");
  const restaurar=i=>cambiarDoc(i,{tipo:"sin_clasificar",estado:"pendiente",motivo:""},"Documento restaurado");
  const docAccion=(i,est)=>{ if(est==="rechazado"&&!motivo.trim()){ showToast("Escribe el motivo abajo para rechazar el documento","error"); return; }
    cambiarDoc(i,{tipo:tipos[i]??r.docs[i].tipo,estado:est,motivo:est==="rechazado"?motivo.trim():""},"Documento "+est); };
  const sec=t=><div style={{fontWeight:700,color:"#1E3A5F",margin:"12px 0 4px",fontSize:13}}>{t}</div>;
  return(<Ventana enLinea titulo={r.direccion+" · depto "+r.depto} onClose={onClose} pie={comite?<button style={BS(true)} onClick={onClose}>Cerrar</button>:<>
      <div style={{flex:"1 1 100%"}}>
        <div style={{fontSize:11,color:"#475467",marginBottom:4}}>Motivos (puedes marcar varios; el texto se arma solo):</div>
        <div style={{display:"flex",flexWrap:"wrap",gap:5}}>{MOTIVOS_CP.map(m=>{ const on=mSel.includes(m[0]);
          return <button key={m[0]} type="button" onClick={()=>{ const n=on?mSel.filter(x=>x!==m[0]):[...mSel,m[0]]; setMSel(n); setMotivo(armarMotivo(n,nota,ctxM)); }}
            style={{fontSize:11,padding:"4px 9px",borderRadius:14,cursor:"pointer",border:"1px solid "+(on?"#1E3A5F":"#D0D5DD"),background:on?"#1E3A5F":"#fff",color:on?"#fff":"#344054"}}>{on?"✓ ":""}{m[1]}</button>; })}</div>
      </div>
      <input style={{...inp,flex:"1 1 100%",fontSize:12}} value={nota} onChange={e=>{ setNota(e.target.value); setMotivo(armarMotivo(mSel,e.target.value,ctxM)); }} placeholder="Comentario adicional (opcional)"/>
      <textarea rows={4} style={{...inp,flex:"1 1 100%",resize:"vertical",fontSize:12,background:"#F9FAFB"}} value={motivo} onChange={e=>setMotivo(e.target.value)} placeholder="Motivo (obligatorio para devolver o rechazar un documento)"/>
      <button style={BS(true)} onClick={()=>copiarTexto(CP_URL_PUBLICO+"?t="+r.token,()=>showToast("Link personal copiado","success"))}>🔗 Copiar link personal</button>
      <button style={BS(true)} disabled={ocup} onClick={recordar}>📧 Reenviar link</button>
      <button style={BS(true)} disabled={!r.token} onClick={()=>imprimirCartasCoprop([r],new Date().getFullYear())}>🖨 Carta con QR</button>
      <button style={{...BS(true),color:"#b45309",borderColor:"#fcd34d"}} disabled={ocup} onClick={()=>validar("devuelto")}>↩️ Devolver</button>
      <button style={BP(true)} disabled={ocup} onClick={()=>validar("aprobado")}>✅ Aprobar</button>
    </>}>
    <ResumenUnidad v={vinc}/>
    <div className={editar?"":"ca-ficha2"}><div className="ca-col">
    <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",background:"#F9FAFB",border:"1px solid #E4E7EC",borderRadius:8,padding:"6px 10px",marginBottom:8,fontSize:12}}>
      {(()=>{ const e=estadoRevision(r), docs=(r.docs||[]).filter(x=>!esNC(x)), vistos=docs.filter(x=>x.estado==="validado"||x.estado==="rechazado").length;
        return <span style={{color:REV_TXT[e][1],fontWeight:600}}>{REV_TXT[e][0]}{docs.length?" · "+vistos+" de "+docs.length+" documentos revisados":""}</span>; })()}
      <span style={{color:"#475467"}}>{revFecha(r)?<>· última revisión <b>{fmtFechaCorta(revFecha(r))}</b>{r.revisadoPor?" por "+r.revisadoPor:""}</>:"· nunca revisada"}</span>
      <span style={{fontSize:11,color:guardando?"#b45309":"#16a34a",marginLeft:"auto"}}>{guardando?"⏳ Guardando "+guardando+"…":"✓ Guardado"}</span>
      {!comite&&<button style={BS(true)} disabled={ocup} onClick={()=>hacer(async()=>{ const x=await cpPost("coprop_revisado",{id:r.id,nota:motivo.trim()}); if(!x.ok) throw new Error(x.error); showToast("Marcada como revisada hoy","success"); await cargar(); })}>✔ Marcar revisado hoy</button>}
    </div>
    {(r.revisiones||[]).length>0&&<details style={{fontSize:11,color:"#475467",marginBottom:8}}><summary style={{cursor:"pointer"}}>Historial de revisiones ({r.revisiones.length})</summary>
      {r.revisiones.map((v,k)=><div key={k} style={{padding:"2px 0"}}>{fmtFechaCorta(v.fecha)} · {v.por} · {v.accion}{v.nota?" — "+v.nota:""}</div>)}</details>}
    <div style={{marginBottom:8}}><span style={{background:b[1],color:b[2],padding:"2px 9px",borderRadius:12,fontWeight:700,fontSize:11}}>{b[0]}</span> <span style={{color:"#475467",fontSize:12}}>Año {r.anio||"—"}{r.origen==="importado"?" · importado del Form":""}</span></div>
    {r.motivo&&<div style={{...alrt("warning")}}>Motivo devolución: {r.motivo}</div>}
    {(r.ediciones||[]).length>0&&<details style={{fontSize:11,color:"#475467",marginBottom:8}}><summary style={{cursor:"pointer"}}>Historial de cambios de datos ({r.ediciones.length})</summary>
      {r.ediciones.map((v,k)=><div key={k} style={{padding:"3px 0",borderBottom:"1px dashed #E4E7EC"}}><b>{fmtFechaCorta(v.fecha)} · {v.por}</b>{(v.cambios||[]).map((c,j)=><div key={j}>{etqCampoCp(c.campo)}: <span style={{textDecoration:"line-through",color:"#98A2B3"}}>{c.antes||"(vacío)"}</span> → {c.despues||"(vacío)"}</div>)}</div>)}</details>}
    <div style={{display:"flex",justifyContent:"flex-end",gap:8,flexWrap:"wrap",margin:"4px 0"}}>
      {!editar&&<button style={BS(true)} title="Se borran los datos del residente principal y de los arrendatarios; quedan guardados en el historial" onClick={async()=>{
        if(!await confirmar("¿Cambió el arrendatario de esta unidad?\n\nSe borrarán los datos del residente principal y los contactos marcados como arrendatario o residente. Lo anterior queda guardado en el historial de cambios. Después ingresa los datos del nuevo arrendatario.")) return;
        const vacios=Object.fromEntries(["res_nombre","res_rut","res_fnac","res_nac","res_tel","res_mail"].filter(k=>(r.datos||{})[k]).map(k=>[k,""]));
        const quedan=(r.contactos||[]).filter(c=>!/arrend|resid/i.test(c.rol||""));
        try{ const x=await cpPost("coprop_editar",{id:r.id,datos:vacios,contactos:quedan}); if(!x.ok) throw new Error(x.error); showToast("Datos del arrendatario anterior guardados en el historial. Ingresa el nuevo.","success"); await cargar(); setEditar(true); }
        catch(e){ showToast("No se pudo: "+e.message,"error"); } }}>🔄 Cambió el arrendatario</button>}
      <button style={editar?BS(true):BP(true)} onClick={()=>setEditar(v=>!v)}>{editar?"Cancelar edición":"✏️ Editar datos"}</button></div>
    {editar?<EditarCoprop r={r} showToast={showToast} alGuardar={async()=>{ setEditar(false); await cargar(); }}/>:<>
    {CP_ETIQ.map(([k,l])=>l===null?<div key={k}>{sec(k)}</div>:(d[k]!==undefined&&d[k]!=="")?<div key={k} style={{display:"flex",gap:8,fontSize:12,padding:"3px 0",borderBottom:"1px dashed #E4E7EC"}}><span style={{flex:"0 0 40%",color:"#475467"}}>{l}</span><span>{String(d[k])}</span></div>:null)}
    </>}
    </div><div className="ca-col">
    <VinculosUnidad v={vinc} comite={comite}/>
    {sec("Documentos")}
    {(r.faltan||[]).length?<div style={{fontSize:12,color:"#b45309",marginBottom:4}}>Faltan: {r.faltan.map(t=>{ const v=t==="dominio"&&(r.docs||[]).find(x=>x.tipo==="dominio"&&x.estado!=="rechazado"&&domVencido(x));
        return (CP_DOC[t]||t)+(v?" (el entregado es de "+String(v.fecha).slice(0,4)+"; se pide uno de "+new Date().getFullYear()+")":""); }).join(", ")}</div>:<div style={{fontSize:12,color:"#059669",marginBottom:4}}>✓ Documentación completa</div>}
    {r.docsEstado&&<div style={{fontSize:11,color:"#475467",marginBottom:4}}>Según Listado: {Object.entries(r.docsEstado).map(([k,v])=>(CP_DOC[k]||"Ficha")+": "+({ok:"entregado",falta:"pendiente",na:"no corresponde",desconoce:"se desconoce"}[v]||v)).join(" · ")}</div>}
    {r.carpetaUrl&&<div style={{fontSize:12,marginBottom:6}}><a href={r.carpetaUrl} target="_blank" rel="noreferrer">📁 Carpeta en Drive ({r.archivosCarpeta==null?"?":r.archivosCarpeta} archivos)</a></div>}
    {(r.docs||[]).some(x=>!esNC(x)&&(x.tipo||"sin_clasificar")==="sin_clasificar")&&<div style={{...alrt("warning"),marginBottom:6}}>Hay documentos sin tipo: indica qué documento es cada uno para que cuente como entregado.</div>}
    {(r.docs||[]).map((x,i)=>{ if(esNC(x)) return null; const est=x.estado||"pendiente", col={validado:"#059669",rechazado:"#D92D20",pendiente:"#2563eb"}[est];
      const tipo=tipos[i]??x.tipo??"sin_clasificar", sinTipo=tipo==="sin_clasificar";
      return(<div key={i} style={{border:"1px solid "+(sinTipo?"#fbbf24":"#E4E7EC"),background:sinTipo?"#fffbeb":"#fff",borderRadius:8,padding:8,marginBottom:6,fontSize:12}}>
        <div style={{fontWeight:700,fontSize:13,color:sinTipo?"#b45309":"#101828",marginBottom:2}}>{sinTipo?"⚠ Documento sin tipo":CP_TIPOS_DOC[tipo]||tipo}
          {tipo==="dominio"&&domVencido(x)&&<span style={{marginLeft:8,fontSize:11,fontWeight:700,color:"#991b1b",background:"#fee2e2",borderRadius:10,padding:"1px 8px"}}>Vencido: es de {String(x.fecha).slice(0,4)}</span>}</div>
        <div><a href={x.url} target="_blank" rel="noreferrer">📎 {x.nombre}</a> <span style={{color:"#475467"}}>{x.fecha||""} · {x.origen||""}</span></div>
        {x.asunto&&<div style={{color:"#475467"}}>Asunto: {x.asunto}</div>}
        {!comite&&<div style={{display:"flex",gap:6,flexWrap:"wrap",alignItems:"center",marginTop:5}}>
          <span style={{color:"#475467"}}>Tipo de documento:</span>
          <select style={{...sel,width:"auto",padding:"4px 6px",...(sinTipo?{borderColor:"#f59e0b"}:{})}} value={tipo} onChange={e=>{ const v=e.target.value; setTipos(t=>({...t,[i]:v})); cambiarDoc(i,{tipo:v}); }}>
            {Object.entries(CP_TIPOS_DOC).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
          <span style={{color:col,fontWeight:700}}>{est}</span>{x.motivo&&<span style={{color:"#D92D20"}}>({x.motivo})</span>}
          <button style={BS(true)} disabled={ocup} onClick={()=>{ if(sinTipo){ showToast("Primero indica qué tipo de documento es","error"); return; } docAccion(i,"validado"); }}>✅ Validar</button>
          <button style={BS(true)} disabled={ocup} onClick={()=>docAccion(i,"rechazado")}>❌ Rechazar</button>
          <button style={{...BS(true),color:"#475467"}} disabled={ocup} title="No es un documento del registro (ej. comprobante de pago): se oculta" onClick={()=>noCorresponde(i)}>🚫 No corresponde</button>
        </div>}
      </div>); })}
    {!comite&&(r.docs||[]).length>1&&<div style={{marginTop:4}}><button style={{...BS(true),color:"#475467"}} disabled={ocup} onClick={()=>hacer(async()=>{ if(await limpiarArchivosCoprop({tipo:"repetidos",id:r.id,showToast})) await cargar(); })}>🔍 Buscar archivos repetidos</button></div>}
    {!comite&&(r.docs||[]).some(esNC)&&<div style={{marginTop:4}}>
      <button onClick={()=>setVerNC(v=>!v)} style={{background:"none",border:"none",color:"#475467",cursor:"pointer",fontSize:12,padding:0}}>{verNC?"▾":"▸"} {(r.docs||[]).filter(esNC).length} archivo(s) marcados como "no corresponde"</button>
      <button style={{...BS(true),marginLeft:8,color:"#b91c1c"}} disabled={ocup} onClick={()=>hacer(async()=>{ if(await limpiarArchivosCoprop({tipo:"nc",id:r.id,showToast})) await cargar(); })}>🗑 Eliminar de Drive</button>
      {verNC&&(r.docs||[]).map((x,i)=>esNC(x)?<div key={"nc"+i} style={{display:"flex",gap:8,alignItems:"center",fontSize:12,color:"#667085",padding:"3px 0"}}>
        <a href={x.url} target="_blank" rel="noreferrer" style={{color:"#667085"}}>📎 {x.nombre}</a><button style={BS(true)} disabled={ocup} onClick={()=>restaurar(i)}>Restaurar</button></div>:null)}
    </div>}
    {!editar&&(r.contactos||[]).length>0&&<>{sec("Contactos de la unidad ("+r.contactos.length+")")}
      <div style={{display:"flex",flexDirection:"column",gap:6,marginBottom:6}}>{r.contactos.map((c,k)=>{ const tel=String(c.telefono||"").replace(/\D/g,""), tel56=tel.length===9?"56"+tel:tel; return(<div key={k} style={{padding:"8px 10px",borderRadius:10,border:"1px solid #E4E7EC",background:"#fff",fontSize:13}}>
        <div style={{display:"flex",alignItems:"center",gap:6,flexWrap:"wrap"}}><b style={{color:"#101828"}}>{c.nombre||"—"}</b>{rolContacto(c.rol)&&<span style={bdg("#175CD3","#EFF8FF")}>{rolContacto(c.rol)}</span>}{c.encargado&&<span style={bdg("#067647","#ECFDF3")}>Encargado</span>}</div>
        <div style={{display:"flex",gap:12,flexWrap:"wrap",marginTop:4,color:"#475467"}}>
          {c.correo&&<a href={"mailto:"+c.correo} style={{color:"#175CD3"}}>✉ {c.correo}</a>}
          {tel&&<a href={"tel:+"+tel56} style={{color:"#175CD3"}}>📞 {c.telefono}</a>}
          {tel.length>=8&&<a href={"https://wa.me/"+tel56} target="_blank" rel="noreferrer" style={{color:"#067647"}}>WhatsApp</a>}
        </div></div>);})}</div></>}
    {sec("Inscripción en el Conservador")}
    <InscripcionCoprop key={r.id+(r.inscripcion?.leidoEl||"")+(r.inscripcion?.editadoEl||"")} r={r} cargar={cargar} showToast={showToast}/>
    {!comite&&sec("Propietario")}
    {!comite&&<div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
      {!(d.prop_rut||d.prop_nombre)?<button style={BS(true)} onClick={()=>setInv("invitar")}>✉ Invitar a registrarse</button>
        :<button style={BS(true)} onClick={()=>setInv("cambio")}>🔄 Cambio de propietario (venta)</button>}
    </div>}
    {inv&&<InvitarCoprop unidad={r} cambio={inv==="cambio"} showToast={showToast} onClose={()=>setInv(null)} alTerminar={cargar}/>}
    {sec("Avisos enviados")}
    <div style={{fontSize:12,color:"#475467"}}>{(r.envios||[]).length?r.envios.map(e=>e.tipo+" ("+e.fecha+")").join(", "):"Ninguno"}</div>
    </div></div>
  </Ventana>);
}

// Ficha con todo lo que se registró en un recibo o pago
const ETQ_DOC=[["numero","N°"],["tipo","Tipo"],["detalle","Detalle"],["nombre","Nombre"],["rut","RUT"],["dir","Dirección"],["depto","Departamento"],["email","Correo"],
  ["fecha","Fecha"],["periodo","Período"],["concepto","Concepto"],["neto","Neto"],["iva","IVA"],["total","Total"],["forma","Forma de pago"],["creado","Registrado el"]];
function FichaDoc({titulo,r,onClose,pie}){
  const val=(k,v)=>["neto","iva","total"].includes(k)?fmtPesos(v):String(v);
  return(<Ventana titulo={titulo} onClose={onClose} pie={pie}>
    {ETQ_DOC.filter(([k])=>r[k]!==undefined&&r[k]!==null&&r[k]!==""&&r[k]!=="—").map(([k,l])=>(
      <div key={k} style={{display:"flex",gap:8,fontSize:13,padding:"6px 0",borderBottom:"1px solid #F2F4F7"}}><span style={{color:"#475467",minWidth:120}}>{l}</span><span style={{fontWeight:500,wordBreak:"break-word"}}>{val(k,r[k])}</span></div>))}
    {(!r.email||r.email==="—")&&<div style={{...alrt("warning"),marginTop:10}}>Este documento se registró sin correo.</div>}
  </Ventana>);
}

function ListaRecibos({showToast}){
  const [lista,setLista]=useState(null), [err,setErr]=useState(""), [q,setQ]=useState(""), [uDir,setUDir]=useState(""), [uDep,setUDep]=useState("");
  const cargar=async()=>{ setErr(""); try{ const d=await gasListar("Recibos"); setLista([...d].sort((a,b)=>String(b.id).localeCompare(String(a.id)))); }catch(e){ setErr(e.message); setLista([]); } };
  useEffect(()=>{ cargar(); },[]);
  const borrar=async r=>{ if(!await confirmar("¿Eliminar el recibo de "+r.nombre+" (depto "+r.depto+")?")) return;
    try{ const j=await gasPost({accion:"borrar",hoja:"Recibos",id:r.id}); if(!j.ok) throw new Error(j.error); showToast("Recibo eliminado","success"); cargar(); }catch(e){ showToast("No se pudo eliminar: "+e.message,"error"); } };
  // Reenvía el PDF por correo (usa el envío de correo del servidor; va con copia a la administración)
  const [reenv,setReenv]=useState(null), [ver,setVer]=useState(null);
  const reenviar=async()=>{ const r=reenv.r, para=reenv.para.trim();
    if(!emailValido(para)){ showToast("Correo no válido","error"); return; }
    setReenv(x=>({...x,env:true}));
    try{ const j=await gasPost({tipo:"email_link",para,asunto:"Comunidad Edificio 12 Norte - Recibo Conforme Depto. "+r.depto+" (reenvío)",
        cuerpo:"Estimado/a "+r.nombre+",\n\nLe reenviamos su recibo conforme de entrega de "+(r.tipo==="Llave"?"llave de acceso"+(r.detalle?" ("+r.detalle+")":""):"control remoto")+" del departamento N° "+r.depto+", "+r.dir+", de fecha "+r.fecha+".\n\nDescargue su documento aquí:\n"+r.pdfUrl+"\n\nSaludos,\nComunidad Edificio 12 Norte de Viña del Mar"});
      if(!j.ok) throw new Error(j.error); showToast("Recibo reenviado a "+para,"success"); setReenv(null);
    }catch(e){ showToast("No se pudo reenviar: "+e.message,"error"); setReenv(x=>x&&({...x,env:false})); } };
  if(lista===null) return <div style={{...card,color:"#475467"}}>Cargando recibos…</div>;
  const t=q.trim().toLowerCase();
  const vis=lista.filter(r=>(!t||[r.nombre,r.depto,r.dir,r.tipo,r.detalle].join(" ").toLowerCase().includes(t))&&(!uDir||numDir(r.dir)===numDir(uDir))&&(!uDep||String(r.depto||"").toUpperCase()===uDep));
  return(<div>
    {err&&<div style={alrt("error")}>{err}</div>}
    <div style={{display:"flex",gap:8,marginBottom:10,alignItems:"center",flexWrap:"wrap"}}>
      <input style={{...inp,maxWidth:280}} value={q} onChange={e=>setQ(e.target.value)} placeholder="Buscar nombre o detalle…"/>
      <select style={{...sel,width:"auto"}} value={uDir} onChange={e=>setUDir(e.target.value)}><option value="">Todas las direcciones</option>{DIRECCIONES_ED.map(d=><option key={d}>{d}</option>)}</select>
      <select style={{...sel,width:"auto"}} value={uDep} onChange={e=>setUDep(e.target.value)}><option value="">Todos los deptos</option>{DEPTOS_ED.map(d=><option key={d}>{d}</option>)}</select>
      <span style={{fontSize:12,color:"#475467"}}>{vis.length} de {lista.length}{uDir&&uDep?" · historial de "+uDir+" "+uDep:""}</span>
    </div>
    {!vis.length?<div style={{...card,color:"#475467",textAlign:"center"}}>No hay recibos.</div>:
    <div style={{...card,padding:0,overflow:"hidden"}}>
      {vis.map((r,i)=>(<div key={r.id} onClick={e=>{ if(!e.target.closest("button,a")) setVer(r); }} style={{display:"flex",alignItems:"center",gap:12,padding:"10px 14px",borderTop:i?"1px solid #EEF0F3":"none",cursor:"pointer"}}>
        <span style={{fontSize:20}}>{r.tipo==="Llave"?"🔑":"📡"}</span>
        <div style={{flex:1,minWidth:0}}><div style={{fontWeight:600,fontSize:13}}>{r.nombre}</div>
          <div style={{fontSize:12,color:"#475467"}}>{r.dir} · depto {r.depto} · {r.tipo}{r.detalle?" ("+r.detalle+")":""} · {r.fecha}</div></div>
        {r.pdfUrl&&r.pdfUrl!=="—"&&<a href={r.pdfUrl} target="_blank" rel="noreferrer" style={{...BS(true),textDecoration:"none"}}>PDF</a>}
        {r.pdfUrl&&r.pdfUrl!=="—"&&<button style={BS(true)} onClick={()=>setReenv({r,para:r.email&&r.email!=="—"?r.email:""})}>✉ Reenviar</button>}
        <button style={BD(true)} onClick={()=>borrar(r)}>Eliminar</button>
      </div>))}
    </div>}
    {ver&&<FichaDoc titulo={"Recibo — "+ver.nombre} r={ver} onClose={()=>setVer(null)} pie={<>
      {ver.pdfUrl&&ver.pdfUrl!=="—"&&<a href={ver.pdfUrl} target="_blank" rel="noreferrer" style={{...BS(true),textDecoration:"none"}}>Ver PDF</a>}
      {ver.pdfUrl&&ver.pdfUrl!=="—"&&<button style={BP(true)} onClick={()=>{setReenv({r:ver,para:ver.email&&ver.email!=="—"?ver.email:""});setVer(null);}}>✉ Reenviar</button>}</>}/>}
    {reenv&&<Ventana titulo={"Reenviar recibo — "+reenv.r.nombre} onClose={()=>setReenv(null)} pie={<><button style={BS(true)} onClick={()=>setReenv(null)}>Cancelar</button><button style={BP(true)} disabled={reenv.env} onClick={reenviar}>{reenv.env?"Enviando…":"Reenviar"}</button></>}>
      <div style={{fontSize:13,color:"#344054",marginBottom:10}}>{reenv.r.tipo} · {reenv.r.dir} depto {reenv.r.depto} · {reenv.r.fecha}</div>
      <label style={lbl}>Enviar a</label><input type="email" style={inp} value={reenv.para} onChange={e=>setReenv(x=>({...x,para:e.target.value}))} placeholder="residente@correo.com" autoFocus/>
      <div style={{fontSize:11,color:"#667085",marginTop:6}}>Puedes cambiar el correo si el residente dio otro. Va con copia a la administración.</div>
    </Ventana>}
  </div>);
}

// Inicio: lo pendiente de las tres áreas, con acceso directo
const hoyCl=()=>new Date().toLocaleDateString("en-CA",{timeZone:"America/Santiago"});
const esHoyPermiso=p=>{ const h=hoyCl(), d=p.datos||{}; return p.estado==="autorizada"&&(p.tipo==="mudanza"?d.fecha===h:(d.fechaInicio||"")<=h&&h<=(d.fechaTermino||d.fechaInicio||"")); };
// App instalable y avisos al celular (Web Push)
let _eventoInstalar=null;
if(typeof window!=="undefined") window.addEventListener("beforeinstallprompt",e=>{ e.preventDefault(); _eventoInstalar=e; });
function AvisosCelular(){
  const soporta=typeof window!=="undefined"&&"serviceWorker" in navigator&&"PushManager" in window&&"Notification" in window;
  const instalada=typeof window!=="undefined"&&(window.matchMedia("(display-mode: standalone)").matches||navigator.standalone===true);
  const ios=typeof navigator!=="undefined"&&/iphone|ipad|ipod/i.test(navigator.userAgent);
  const [estado,setEstado]=useState(soporta?Notification.permission:"no");
  const [activo,setActivo]=useState(false), [ocup,setOcup]=useState(false), [msg,setMsg]=useState(""), [puedeInstalar,setPuedeInstalar]=useState(!!_eventoInstalar);
  useEffect(()=>{ const f=e=>{ e.preventDefault(); _eventoInstalar=e; setPuedeInstalar(true); }; window.addEventListener("beforeinstallprompt",f);
    if(soporta) navigator.serviceWorker.getRegistration().then(r=>r&&r.pushManager.getSubscription()).then(s=>setActivo(!!s)).catch(()=>{});
    return ()=>window.removeEventListener("beforeinstallprompt",f); },[]);
  const activar=async()=>{ setOcup(true); setMsg("");
    try{
      const reg=await navigator.serviceWorker.register("/sw.js"); await navigator.serviceWorker.ready;
      const p=await Notification.requestPermission(); setEstado(p); if(p!=="granted") throw new Error("No diste permiso para notificaciones. Puedes activarlo en la configuración del navegador.");
      const k=await (await fetch("/api/permisos",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({accion:"push_clave"})})).json();
      const b=atob(k.clave.replace(/-/g,"+").replace(/_/g,"/")), clave=Uint8Array.from(b,c=>c.charCodeAt(0));
      const sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:clave});
      const t=fbAuth.currentUser?await fbAuth.currentUser.getIdToken():"";
      const j=await (await fetch("/api/permisos",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({accion:"push_suscribir",idToken:t,sub:sub.toJSON(),prueba:true})})).json();
      if(!j.ok) throw new Error(j.error||"No se pudo activar");
      setActivo(true); setMsg("Listo: te llegará un aviso de prueba.");
    }catch(e){ setMsg(e.message); }
    setOcup(false); };
  const instalar=async()=>{ if(_eventoInstalar){ _eventoInstalar.prompt(); await _eventoInstalar.userChoice.catch(()=>{}); _eventoInstalar=null; setPuedeInstalar(false); } };
  if(activo&&(instalada||!puedeInstalar)) return null;
  const b={border:"none",borderRadius:8,padding:"8px 14px",fontWeight:700,cursor:"pointer",fontSize:13};
  return(<div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap",background:"#EEF4FF",border:"1px solid #C7D7FE",borderRadius:12,padding:"10px 14px",marginBottom:12,fontSize:13}}>
    <div style={{flex:"1 1 240px",color:"#1E3A5F"}}><b>📲 CondoAdmin en tu celular</b><br/>
      {ios&&!instalada?"En iPhone: abre en Safari, toca Compartir → \"Agregar a inicio\" y luego activa los avisos desde el ícono.":!soporta?"Este navegador no permite avisos. Usa Chrome (Android) o la app instalada en iPhone.":"Instala la app y recibe un aviso cuando entre una solicitud."}
      {msg&&<div style={{marginTop:4,color:msg.startsWith("Listo")?"#067647":"#B42318"}}>{msg}</div>}</div>
    {puedeInstalar&&!instalada&&<button style={{...b,background:"#fff",color:"#1E3A5F",border:"1px solid #1E3A5F"}} onClick={instalar}>Instalar app</button>}
    {soporta&&!activo&&<button style={{...b,background:"#1E3A5F",color:"#fff"}} disabled={ocup} onClick={activar}>{ocup?"Activando…":"🔔 Activar avisos"}</button>}
  </div>);
}
function HoyConserjeria({permisos,setView}){
  const hoy=(permisos||[]).filter(esHoyPermiso);
  return(<><AvisosCelular/><button onClick={()=>setView("permisos")} style={{width:"100%",textAlign:"left",background:"#fff",border:"1px solid #E4E7EC",borderLeft:"4px solid #7c3aed",borderRadius:10,padding:"12px 14px",cursor:"pointer",marginBottom:14,display:"flex",gap:12,alignItems:"center"}}>
    <span style={{fontSize:22}}>📅</span><span style={{flex:1}}><span style={{display:"block",fontSize:12,color:"#475467",fontWeight:600}}>Mudanzas y obras autorizadas hoy</span>
    <span style={{display:"block",fontSize:22,fontWeight:800,color:"#101828"}}>{permisos===null?"…":hoy.length}</span>
    <span style={{display:"block",fontSize:12,color:"#667085"}}>{hoy.slice(0,4).map(p=>(p.tipo==="mudanza"?"Mudanza ":"Obra ")+p.direccion+" "+p.depto).join(" · ")||"Nada programado"}</span></span><span style={{color:"#667085"}}>›</span></button></>);
}
function AccesosRapidos({nAbiertas,nOrdVenc,setView,mob,permisos}){
  const [pk,setPk]=useState(null), [ct,setCt]=useState(null), [cp,setCp]=useState(null), [pv,setPv]=useState(null);
  const nPerm=permisos?permisos.filter(p=>p.estado==="recibida").length:null, nHoy=permisos?permisos.filter(esHoyPermiso).length:null;
  useEffect(()=>{
    (async()=>{ try{ const r=await cpPost("coprop_listar"); setCp(r.ok?(r.data||[]).filter(x=>x.anio===r.anio&&x.estado==="pendiente_revision").length:"—"); }catch(_){ setCp("—"); } })();
    (async()=>{ try{ const sn=await getDocs(query(collection(fbDb,"parking_registros"),where("estadoPrestamo","==","activo"))); const lim=new Date(Date.now()+15*864e5).toISOString().slice(0,10);
      setPv(sn.docs.map(d=>d.data()).filter(x=>x.caduca6m&&x.fechaVencP&&String(x.fechaVencP).slice(0,10)<=lim).length); }catch(_){ setPv("—"); } })();
    (async()=>{ try{ const sn=await getDocs(query(collection(fbDb,"parking_registros"),where("estadoRegistro","==","pendiente"))); setPk(sn.size); }catch(_){ setPk("—"); } })();
    (async()=>{ try{ const t=await fbAuth.currentUser?.getIdToken(); const j=await (await fetch(GAS_EDIFICIO+"?accion=listar&hoja=Controles&clave="+encodeURIComponent(t||""))).json();
      setCt(j.ok?(j.data||[]).filter(x=>x.tipo==="solicitud_ctrl"&&["pendiente","pago_pendiente"].includes(x.estado)).length:"—"); }catch(_){ setCt("—"); } })();
  },[]);
  const T=({ico,tit,n,sub,color,ir})=>(
    <button onClick={()=>setView(ir)} style={{flex:"1 1 160px",textAlign:"left",background:"#fff",border:"1px solid #E4E7EC",borderLeft:"4px solid "+color,borderRadius:10,padding:"12px 14px",cursor:"pointer",display:"flex",alignItems:"center",gap:12}}>
      <span style={{fontSize:22}}>{ico}</span>
      <span style={{flex:1,minWidth:0}}><span style={{display:"block",fontSize:12,color:"#475467",fontWeight:600}}>{tit}</span>
        <span style={{display:"block",fontSize:22,fontWeight:800,color:"#101828",lineHeight:1.2}}>{n===null?"…":n}</span>
        <span style={{display:"block",fontSize:11,color:"#667085"}}>{sub}</span></span>
      <span style={{color:"#667085"}}>›</span>
    </button>);
  return(<>
    <AvisosCelular/>
    {nPerm>0&&<div role="alert" style={{display:"flex",alignItems:"center",gap:12,flexWrap:"wrap",background:"#FEF3F2",border:"1.5px solid #FDA29B",borderRadius:12,padding:"12px 14px",marginBottom:12}}>
      <div style={{flex:"1 1 240px",fontWeight:700,color:"#B42318"}}>🔔 {nPerm} solicitud{nPerm===1?"":"es"} de permiso por revisar</div>
      <button onClick={()=>setView("permisos")} style={{background:"#B42318",color:"#fff",border:"none",borderRadius:8,padding:"8px 14px",fontWeight:700,cursor:"pointer"}}>Revisar</button></div>}
    <div style={{display:"flex",gap:10,flexWrap:"wrap",marginBottom:14}}>
      <T ico="📋" tit="Solicitudes abiertas" n={nAbiertas} sub={nOrdVenc?nOrdVenc+" órdenes vencidas":"Ver solicitudes"} color="#3b82f6" ir="requests"/>
      <T ico="🅿️" tit="Parking por visar" n={pk} sub="Registros pendientes" color="#16a34a" ir="parking"/>
      <T ico="📡" tit="Controles por revisar" n={ct} sub="Solicitudes de control" color="#d97706" ir="comprobantes"/>
      <T ico="📝" tit="Permisos por revisar" n={nPerm} sub="Mudanzas y obras recibidas" color="#7c3aed" ir="permisos"/>
      <T ico="📅" tit="Autorizados hoy" n={nHoy} sub="Mudanzas u obras en curso" color="#0891b2" ir="permisos"/>
      <T ico="👥" tit="Registro por revisar" n={cp} sub="Copropietarios recibidos" color="#1E3A5F" ir="copropietarios"/>
      <T ico="⌛" tit="Préstamos por vencer" n={pv} sub="Parking, próximos 15 días" color="#b45309" ir="parking"/>
    </div>
    </>);
}
let volverAlMenu=null; // usuario que vuelve al menú de módulos sin cerrar sesión
function SitioIntegrado({titulo,url}){
  const ref=useRef(null);
  const origen=new URL(url).origin;
  const enviar=async()=>{
    const u=fbAuth.currentUser; if(!u||!ref.current) return;
    try{ ref.current.contentWindow.postMessage({tipo:"condoadmin-sesion",token:await u.getIdToken(),refreshToken:u.refreshToken,email:u.email},origen); }catch(_){}
  };
  useEffect(()=>{
    const alRecibir=ev=>{ if(ev.origin===origen&&ev.data&&ev.data.tipo==="listo-para-sesion") enviar(); };
    window.addEventListener("message",alRecibir);
    const t=setInterval(async()=>{ const u=fbAuth.currentUser; if(u){ await u.getIdToken(true); enviar(); } },45*60*1000);
    return()=>{ window.removeEventListener("message",alRecibir); clearInterval(t); };
  },[url]);
  return(
    <div style={{display:"flex",flexDirection:"column",height:"calc(100vh - 84px)",margin:"-8px -4px 0"}}>
      <iframe ref={ref} src={url} title={titulo} onLoad={enviar} style={{flex:1,width:"100%",border:"none",borderRadius:10,background:"#F2F4F7"}}/>
    </div>
  );
}

function CloseModal({req,atts,setAtts,role,onClose,onConfirm,showToast,sinOrden,pendientes=0}){
  const [motSO,setMotSO]=useState(""); const [errSO,setErrSO]=useState(false);
  const closure=atts.filter(a=>a.requestId===req.id&&a.type==="cierre");
  const [showEv,setShowEv]=useState(false);
  const [nota,setNota]=useState("");
  const [err,setErr]=useState(false);
  const confirmar=()=>{ let bad=false; if(sinOrden&&!motSO){setErrSO(true);bad=true;} if(!nota.trim()){setErr(true);bad=true;} if(bad) return; onConfirm(nota.trim(),sinOrden?motSO:null); };
  return(
    <div style={MSt}>
      <div style={{background:"#fff",borderRadius:12,width:"100%",maxWidth:460,padding:"20px",marginTop:16}}>
        <h3 style={{margin:"0 0 4px",fontSize:15}}>Cerrar solicitud {req.code}</h3>
        <div style={{fontSize:12,color:"#475467",marginBottom:12}}>{tieneCorreo(req)?"Se avisará a "+req.requesterEmail+" y se le preguntará si quedó resuelto.":"Esta solicitud no tiene correo de contacto; no se enviará aviso."}</div>
        {pendientes>0&&<div style={{...alrt("warning"),marginBottom:10}}>Esta solicitud tiene {pendientes} orden{pendientes>1?"es":""} de trabajo sin completar. Al cerrarla, {pendientes>1?"quedarán":"quedará"} <b>cancelada{pendientes>1?"s":""}</b> (con una nota en la orden).</div>}
        {sinOrden&&<div style={{marginBottom:10}}>
          <label style={lbl}>Se cierra sin orden de trabajo. Motivo *</label>
          <select style={{...sel,width:"100%",...(errSO?{borderColor:"#ef4444",background:"#fef2f2"}:{})}} value={motSO} onChange={ev=>{setMotSO(ev.target.value);setErrSO(false);}}><option value="">Seleccione…</option>{MOTIVOS_SIN_ORDEN.map(m=><option key={m}>{m}</option>)}</select>
          {errSO&&<div style={{color:"#ef4444",fontSize:11,marginTop:2}}>Elige el motivo. Queda en el historial y en los reportes.</div>}
        </div>}
        <label style={lbl}>¿Qué se hizo? *</label>
        <textarea autoFocus style={{...inp,height:80,resize:"vertical",fontFamily:"inherit",...(err?{borderColor:"#ef4444",background:"#fef2f2"}:{})}} value={nota} onChange={ev=>{setNota(ev.target.value);setErr(false);}} placeholder="Ej: Se cambió el flexible del lavamanos y se probó sin filtraciones."/>
        {err&&<div style={{color:"#ef4444",fontSize:11,marginTop:2}}>Escribe una nota de cierre. El residente la verá en el correo.</div>}
        <div style={{display:"flex",alignItems:"center",gap:8,marginTop:10}}>
          <button style={BS(true)} onClick={()=>setShowEv(true)}>📷 Agregar foto de cierre</button>
          <span style={{fontSize:11,color:"#667085"}}>{closure.length>0?closure.length+" foto(s) agregada(s)":"Opcional"}</span>
        </div>
        <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:16}}>
          <button style={BS(true)} onClick={onClose}>Cancelar</button>
          <button style={BSu(true)} onClick={confirmar}>✓ Cerrar solicitud</button>
        </div>
      </div>
      {showEv&&<EvidModal type="cierre" requestId={req.id} role={role} atts={atts} setAtts={setAtts} showToast={showToast} onClose={()=>setShowEv(false)}/>}
    </div>
  );
}

// ── NewReqModal ────────────────────────────────────────────────────────────
// Datos de contacto del residente recordados en este dispositivo (para no volver a escribirlos)
const RES_LS="ca_residente";
const getResLS=()=>{ try{ return JSON.parse(localStorage.getItem(RES_LS)||"{}")||{}; }catch(_){ return {}; } };
const setResLS=d=>{ try{ localStorage.setItem(RES_LS,JSON.stringify(d)); }catch(_){} };
const PRIO_HELP={
  Baja:"Puede esperar. No afecta el uso normal.",
  Media:"Molesta, pero se puede seguir usando.",
  Alta:"Impide el uso normal o puede empeorar pronto.",
  Emergencia:"Riesgo para personas o daño grave (fuga de gas o agua, corte eléctrico general, ascensor detenido con personas).",
};
const MAX_FOTOS=6;
// Departamentos / unidades del condominio
const UNIDADES=["A1","B2","C3","D4","E5","E6","F5","F6","G7","H8"];

// Prioridad automática: la define el sistema según lo que se reporta
const _norm=t=>String(t||"").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"");
const PRIO_REGLAS=[
  // Emergencia: riesgo para personas o daño grave
  {p:"Emergencia",cat:{Gas:["Olor a gas","Fuga"],Ascensores:["Parada emergencia"],Seguridad:["Incidente","Acceso no autorizado"]},
   txt:["olor a gas","fuga de gas","incendio","fuego","humo","explosion","inundacion","inundado","atrapad","encerrad","electrocut","chispa","cortocircuito","herido","accidente","robo","asalto","intruso","derrumbe"]},
  // Alta: impide el uso normal o puede empeorar pronto
  {p:"Alta",cat:{Electricidad:["Corte de luz","Tablero electrico","Falla de circuito"],Gas:["Corte suministro"],Agua:["Corte de agua","Fuga"],Filtraciones:["Techo"],Ascensores:["Puerta defectuosa","Ruido anormal","Otro"],Citofonia:["Puerta danada","Control acceso"],Perimetral:["Porton peatonal","Porton vehicular","Cerco electrico"],Motor:["Motor porton vehicular","Motor porton peatonal","Automatismo danado","Barrera vehicular"],Seguridad:["Alarma","Camara danada"]},
   txt:["sin luz","sin agua","sin gas","no funciona","no abre","no cierra","gotea","goteando","filtracion","se moja","no puedo salir","no puedo entrar","ascensor detenido","porton no"]},
  // Baja: puede esperar
  {p:"Baja",cat:{Jardines:["Poda","Dano en plantas","Riego","Sistema riego","Otro"],Aseo:["Pasillo sucio","Area comun","Otro"],Otros:["Mascotas","Ruidos molestos"],"Espacios comunes":["Sala eventos","Quincho","Gimnasio"]},txt:[]},
];
const PRIO_ORD={Emergencia:0,Alta:1,Media:2,Baja:3};
// Devuelve {p, motivo}. Las palabras de la descripción pueden subir la prioridad, nunca bajarla.
const prioAuto=(cat,sub,desc)=>{
  const d=_norm(desc);
  let p="Media", motivo="Prioridad estándar";
  for(const r of PRIO_REGLAS){ const l=r.cat[cat]; if(l&&l.includes(sub)){ p=r.p; motivo="Por el tipo de problema ("+cat+" / "+sub+")"; break; } }
  for(const r of PRIO_REGLAS){
    if(PRIO_ORD[r.p]>=PRIO_ORD[p]) continue;
    const w=r.txt.find(k=>d.includes(k));
    if(w){ p=r.p; motivo="La descripción menciona «"+w+"»"; break; }
  }
  return {p,motivo};
};

const CTRL_SUBS=[["Falla","No funciona o funciona mal"],["Pérdida o robo","Reposición $15.000"],["Segundo control","2° control $15.000"]];
function NewReqModal({role,reqs,setReqs,addEmail,showToast,onClose,onOpen,cats,towers,session,usuarios}){
  const mob=useMob();
  const actCats=cats.filter(c=>c.active);
  const actTowers=towers.filter(t=>t.active);
  const initCat=actCats[0]||{name:"",subs:[""]};
  const initTower=actTowers[0]||{name:""};
  const isAdmin=role==="Administrador"||role==="Administrador Edificio";
  const esResidente=role==="Residente";
  const [tipo,setTipo]=useState(isAdmin?"Administrativo":"Incidencia");
  const [que,setQue]=useState("depto"); // depto | comun | control
  const adminCatList=Object.keys(ADMIN_CATS);
  const [adminCat,setAdminCat]=useState(adminCatList[0]);
  const [adminSub,setAdminSub]=useState(ADMIN_CATS[adminCatList[0]][0]);
  const [f,setF]=useState(()=>{
    const rec=esResidente?getResLS():{};
    const torreOk=rec.tower&&actTowers.some(t=>t.name===rec.tower);
    if(rec.unit&&!UNIDADES.includes(rec.unit)) rec.unit="";
    return {requesterName:session?.nombre&&session.id!=="guest"?session.nombre:(rec.requesterName||""),requesterEmail:session?.email||rec.requesterEmail||"",requesterPhone:rec.requesterPhone||"",tower:torreOk?rec.tower:initTower.name,unit:rec.unit||"",category:initCat.name,subcategory:initCat.subs[0]||"",description:"",priority:"Media",accessPermission:false,confirm:true,affectedTowers:[]};
  });

  const isAreaComun=f.tower==="Comun";
  const [errs,setErrs]=useState({});
  const [prevs,setPrevs]=useState([]); // {id,name,url,file}
  const [done,setDone]=useState(null);
  const [saving,setSaving]=useState(false);
  const fileRef=useRef();
  const boxRef=useRef();
  // Al editar un campo se borra su error, para que el rojo desaparezca apenas se corrige
  const setFld=(k,v)=>{setF(p=>({...p,[k]:v}));setErrs(p=>{if(!p[k])return p;const n={...p};delete n[k];return n;});};
  const elegirQue=k=>{
    setQue(k); setErrs({});
    const torre1=(actTowers.find(t=>t.name!=="Comun")||initTower).name, rec=getResLS();
    setF(p=>{
      const n={...p};
      if(k==="comun"){ if(p.tower!=="Comun"){ n.tower="Comun"; n.unit=""; } }
      else if(p.tower==="Comun"){ n.tower=rec.tower&&rec.tower!=="Comun"&&actTowers.some(t=>t.name===rec.tower)?rec.tower:torre1; n.unit=rec.unit&&UNIDADES.includes(rec.unit)?rec.unit:""; n.affectedTowers=[]; }
      if(k==="control"){ n.category="Control remoto"; n.subcategory=CTRL_SUBS[0][0]; }
      else if(p.category==="Control remoto"){ n.category=initCat.name; n.subcategory=initCat.subs[0]||""; }
      return n;
    });
  };
  const inpM=mob?{...inp,fontSize:16,padding:"10px"}:inp;   // 16px evita el zoom automático en iPhone
  const selM=mob?{...sel,fontSize:16,padding:"10px"}:sel;
  const errTxt=k=>errs[k]?<div style={{color:"#ef4444",fontSize:11,marginTop:2}}>{errs[k]}</div>:null;
  const bErr=k=>errs[k]?{borderColor:"#ef4444",background:"#fef2f2"}:{};
  const secT=t=><div style={{gridColumn:"1/-1",fontSize:12,fontWeight:700,color:"#475467",textTransform:"uppercase",letterSpacing:.4,margin:"6px 0 8px",paddingBottom:4,borderBottom:"1px solid #F2F4F7"}}>{t}</div>;

  const validate=()=>{
    const err={};
    if(tipo==="Incidencia"){
      if(!f.unit.trim()||(!isAreaComun&&!UNIDADES.includes(f.unit))) err.unit=isAreaComun?"Indica el lugar (ej: piscina, hall)":"Selecciona tu departamento";
      if(!f.requesterName.trim()) err.requesterName="Escribe tu nombre";
      if(!/^\S+@\S+\.\S+$/.test(f.requesterEmail.trim())) err.requesterEmail="Escribe un correo válido (ej: nombre@gmail.com)";
    }
    if(f.description.trim().length<10) err.description="Cuéntanos un poco más (mínimo 10 caracteres)";
    setErrs(err);
    const ok=!Object.keys(err).length;
    // Lleva la pantalla al primer campo con error
    if(!ok) setTimeout(()=>{const el=boxRef.current&&boxRef.current.querySelector("[data-err='1']");if(el){el.scrollIntoView({behavior:"smooth",block:"center"});const i=el.querySelector("input,textarea");if(i)i.focus({preventScroll:true});}},50);
    return ok;
  };

  const handleFiles=ev=>{
    const files=Array.from(ev.target.files||[]);
    ev.target.value=""; // permite volver a elegir la misma foto
    let libres=MAX_FOTOS-prevs.length;
    files.forEach(fi=>{
      if(!fi.type.startsWith("image/")){showToast(fi.name+" no es una imagen","error");return;}
      if(libres<=0){showToast("Máximo "+MAX_FOTOS+" fotos","error");return;}
      libres--;
      const id=uid();
      const rd=new FileReader();
      achicarFoto(fi).then(url=>{ if(url) setPrevs(p=>p.length>=MAX_FOTOS?p:[...p,{id,name:fi.name,url,file:fi}]); else showToast("No se pudo leer "+fi.name,"error"); });
    });
  };

  const submit=async()=>{
    if(saving||!validate()) return;
    setSaving(true);
    try{
      const invitado=usaServidor(session);
      let code=invitado?"SOL-NUEVA":genCode(reqs,"SOL-"); const now=new Date().toISOString();
      const datos={...f,priority:prioFinal,requesterName:f.requesterName.trim(),requesterEmail:f.requesterEmail.trim().toLowerCase(),requesterPhone:f.requesterPhone.trim(),unit:f.unit.trim(),description:f.description.trim()};
      const attachmentsInitial=await Promise.all(prevs.map(async pv=>{
        const path=code+"/inicial/"+uid()+"_"+pv.name; let url=pv.url;
        try{if(pv.file&&!invitado)url=await uploadImg(pv.file,path);}catch(_){}
        return{id:"a"+uid(),requestId:code,type:"inicial",name:pv.name,date:now,user:datos.requesterName,preview:url,comment:""};
      }));
      const categoria=tipo==="Administrativo"?adminCat:f.category;
      const nr=normReq({id:code,code,createdAt:now,...datos,
        category:categoria,
        subcategory:tipo==="Administrativo"?adminSub:f.subcategory,
        affectedTowers:isAreaComun?(f.affectedTowers.length===0?"Todas":f.affectedTowers.join(", ")):null,
        status:"Ingresada",assignedTo:"Sin asignar",
        history:[{date:now,user:datos.requesterName||role,action:"Solicitud creada",from:null,to:"Ingresada",note:tipo==="Incidencia"?"Prioridad automática: "+prioFinal+" ("+auto.motivo+")":""}],
        prioAuto:tipo==="Incidencia",attachmentsInitial,dueDate:null,isUrgent:prioFinal==="Emergencia"});
      if(invitado){
        // Sin sesión la app no puede escribir en la base: la registra el servidor y asigna el código
        const r=await apiPost("/api/crear-solicitud",{solicitud:{...nr,historyNote:nr.history[0].note}});
        if(!r.ok) throw new Error(r.error||"No se pudo registrar la solicitud");
        code=r.code; nr.id=code; nr.code=code;
        nr.attachmentsInitial=nr.attachmentsInitial.map(a=>({...a,requestId:code}));
      } else setReqs(p=>[nr,...p]);
      if(esResidente) setResLS({requesterName:datos.requesterName,requesterEmail:datos.requesterEmail,requesterPhone:datos.requesterPhone,tower:f.tower,unit:isAreaComun?(getResLS().unit||""):datos.unit});
      // Mail al solicitante
      if(datos.requesterEmail.includes("@")&&!invitado){
        addEmail({requestId:code,date:now,to:datos.requesterEmail,subject:"[CondoAdmin] Solicitud "+code+" recibida",type:"Creacion",status:"Enviado",body:"Su solicitud fue registrada. Código: "+code+".\n\nLe contactaremos a la brevedad."});
      }
      // Aviso a administradores: lo envía el servidor (no depende de que esta persona pueda leer la lista de usuarios)
      if(!invitado) apiPost("/api/crear-solicitud",{avisar:code}).then(r=>{if(!r.ok)console.warn("Aviso a administradores no enviado",r);}).catch(ex=>console.warn("Aviso a administradores",ex));
      setDone(nr); showToast("Solicitud "+code+" creada");
    }catch(ex){
      console.error("Error creando solicitud",ex);
      // Si no está en el Registro de Copropietarios, se le ofrece ir a registrarse (el aviso no desaparece solo)
      if(ex&&/Registro de Copropietarios/.test(ex.message||"")){ if(await confirmar(ex.message.replace(/\s*https?:\S+/g,"")+"\n\nSi es una EMERGENCIA, márcala como emergencia o llama a conserjería.\n\n¿Quieres ir al Registro de Copropietarios ahora?")) window.open("https://com12norte.github.io/administracion-edificio/copropietario.html","_blank"); return; }
      showToast((ex&&ex.message&&!/fetch/i.test(ex.message)?ex.message:"No se pudo enviar la solicitud. Revisa tu conexión e intenta de nuevo."),"error");
    }finally{
      setSaving(false);
    }
  };

  const hayCambios=f.description.trim().length>0||prevs.length>0;
  const cerrar=async ()=>{ if(saving) return; if(hayCambios&&!await confirmar("¿Salir sin enviar? Se perderá lo que escribiste.")) return; onClose(); };
  const otra=()=>{ setDone(null); setPrevs([]); setErrs({}); setF(p=>({...p,description:"",priority:"Media",accessPermission:false,affectedTowers:[]})); };

  const curCat=actCats.find(c=>c.name===f.category);
  // Incidencias: la prioridad la calcula el sistema. Solicitudes administrativas: la elige el administrador.
  const auto=prioAuto(f.category,f.subcategory,f.description);
  const prioFinal=tipo==="Incidencia"?auto.p:f.priority;
  const descLen=f.description.trim().length;

  if(done) return(
    <div style={MSt}>
      <div style={{background:"#fff",borderRadius:12,width:"100%",maxWidth:420,padding:"24px",marginTop:16,textAlign:"center"}}>
        <div style={{fontSize:48,marginBottom:8}}>✅</div>
        <h3 style={{margin:"0 0 6px"}}>Solicitud recibida</h3>
        <div style={{fontSize:12,color:"#475467",marginBottom:8}}>Tu código de seguimiento es</div>
        <div style={{...bdg("#10b981","#f0fdf4"),fontSize:18,padding:"6px 16px",display:"inline-flex",marginBottom:12}}>{done.code}</div>
        <div style={{fontSize:13,color:"#475467",lineHeight:1.5,marginBottom:18,textAlign:"left",background:"#F9FAFB",borderRadius:8,padding:"10px 12px"}}>
          <div>• La administración la revisará y asignará un responsable.</div>
          {done.requesterEmail&&<div>• Enviamos la confirmación a <strong>{done.requesterEmail}</strong>.</div>}
          <div>• Puedes ver su avance en {esResidente?"«Mis solicitudes»":"el listado de solicitudes"} con este código.</div>
        </div>
        <div style={{display:"flex",gap:8,justifyContent:"center",flexWrap:"wrap"}}>
          {!usaServidor(session)&&<button style={BP(true)} onClick={()=>{onClose();onOpen(done);}}>Ver solicitud</button>}
          <button style={BS(true)} onClick={otra}>+ Ingresar otra</button>
          <button style={BS(true)} onClick={onClose}>Cerrar</button>
        </div>
      </div>
    </div>
  );

  const cols=mob?"1fr":"1fr 1fr";
  return(
    <div style={MSt}>
      <div ref={boxRef} style={{background:"#fff",borderRadius:12,width:"100%",maxWidth:680,padding:mob?"16px 14px":"20px",marginTop:mob?4:16,marginBottom:16}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:14}}>
          <div>
            <h3 style={{margin:0,fontSize:16}}>{isAdmin?"Nueva solicitud":"Reportar incidencia"}</h3>
            {!isAdmin&&<div style={{fontSize:12,color:"#475467",marginTop:2}}>Toma menos de un minuto. Los campos con * son obligatorios.</div>}
          </div>
          <button style={BG(true)} onClick={cerrar} aria-label="Cerrar">✕</button>
        </div>
        {isAdmin&&(
          <div style={{display:"flex",gap:10,marginBottom:16}}>
            {["Administrativo","Incidencia"].map(tp=>{
              const isActive=tipo===tp;
              const color=tp==="Administrativo"?"#6366f1":"#ef4444";
              return <button key={tp} onClick={()=>{setTipo(tp);setErrs({});}} style={{flex:1,padding:"12px",borderRadius:10,border:"2px solid "+(isActive?color:"#E4E7EC"),background:isActive?(tp==="Administrativo"?"#eef2ff":"#fef2f2"):"#f9fafb",color:isActive?color:"#6b7280",fontWeight:isActive?700:400,cursor:"pointer",fontSize:14}}>{tp==="Administrativo"?"📋 Administrativo":"🚨 Incidencia"}</button>;
            })}
          </div>
        )}
        <div style={{display:"grid",gridTemplateColumns:cols,columnGap:10}}>
          {tipo==="Incidencia"&&(
            <>
              {secT("🧭 ¿Qué quieres reportar?")}
              <div style={{gridColumn:"1/-1",display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:8,marginBottom:12}}>
                {[["depto","🏠","Mi departamento"],["comun","🏊","Espacio común"],["control","🎛️","Control remoto"]].map(([k,ic,t])=>{ const on=que===k; return(
                  <button key={k} type="button" onClick={()=>elegirQue(k)} style={{padding:"10px 6px",borderRadius:10,cursor:"pointer",textAlign:"center",fontFamily:"inherit",border:"2px solid "+(on?"#1E3A5F":"#E4E7EC"),background:on?"#eff6ff":"#f9fafb",color:"#101828"}}>
                    <div style={{fontSize:22}}>{ic}</div><div style={{fontSize:12,fontWeight:on?700:500,marginTop:2}}>{t}</div></button>);})}
              </div>
              {que==="control"&&<div style={{gridColumn:"1/-1",fontSize:12,color:"#475467",background:"#F9FAFB",border:"1px solid #E4E7EC",borderRadius:8,padding:"8px 10px",marginBottom:10}}>Para pedir un control debes tener el Registro de Copropietarios de tu unidad al día. La administración revisa la solicitud: si hay que reponerlo o es un 2° control (valor $15.000), te enviará por correo el link para la declaración y el pago.</div>}
              {secT("📍 ¿Dónde ocurre?")}
              <div style={fg}><label style={lbl}>Torre / sector</label><select style={selM} value={f.tower} onChange={ev=>{const v=ev.target.value;if(v==="Comun"&&que!=="comun")elegirQue("comun");else if(v!=="Comun"&&que==="comun")setQue("depto");setF(p=>({...p,tower:v,affectedTowers:[],unit:(v==="Comun")===(p.tower==="Comun")?p.unit:""}));}}>{actTowers.map(t=><option key={t.id} value={t.name}>{t.label}</option>)}</select></div>
              <div style={fg} data-err={errs.unit?"1":"0"}><label style={lbl}>{isAreaComun?"Lugar *":"Departamento / unidad *"}</label>{isAreaComun
                ?<input style={{...inpM,...bErr("unit")}} value={f.unit} onChange={ev=>setFld("unit",ev.target.value)} placeholder="ej: piscina, hall de acceso, estacionamiento -1"/>
                :<select style={{...selM,...bErr("unit"),color:f.unit?"#101828":"#667085"}} value={UNIDADES.includes(f.unit)?f.unit:""} onChange={ev=>setFld("unit",ev.target.value)}><option value="">Selecciona…</option>{UNIDADES.map(u=><option key={u} value={u} style={{color:"#101828"}}>{u}</option>)}</select>}{errTxt("unit")}</div>

              {/* Si es Area Común: selector de torres afectadas */}
              {isAreaComun&&(
                <div style={{...fg,gridColumn:"1/-1"}}>
                  <label style={lbl}>Torres afectadas</label>
                  <div style={{display:"flex",gap:8,flexWrap:"wrap",marginTop:4}}>
                    <label style={{display:"flex",alignItems:"center",gap:6,fontSize:13,cursor:"pointer",padding:"6px 12px",borderRadius:8,border:"2px solid "+(f.affectedTowers.length===0?"#3b82f6":"#E4E7EC"),background:f.affectedTowers.length===0?"#eff6ff":"#f9fafb",color:f.affectedTowers.length===0?"#1d4ed8":"#374151",fontWeight:f.affectedTowers.length===0?700:400}}>
                      <input type="radio" name="affTowers" style={{display:"none"}} checked={f.affectedTowers.length===0} onChange={()=>setFld("affectedTowers",[])}/>
                      Todas las torres
                    </label>
                    {actTowers.filter(t=>t.name!=="Comun").map(t=>{
                      const sel2=f.affectedTowers.includes(t.name);
                      return(
                        <label key={t.id} style={{display:"flex",alignItems:"center",gap:6,fontSize:13,cursor:"pointer",padding:"6px 12px",borderRadius:8,border:"2px solid "+(sel2?"#6366f1":"#E4E7EC"),background:sel2?"#eef2ff":"#f9fafb",color:sel2?"#4338ca":"#374151",fontWeight:sel2?700:400}}>
                          <input type="checkbox" style={{display:"none"}} checked={sel2} onChange={()=>{
                            const cur=f.affectedTowers;
                            setFld("affectedTowers",sel2?cur.filter(x=>x!==t.name):[...cur,t.name]);
                          }}/>
                          {t.label}
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {secT("📝 ¿Qué ocurre?")}
              {que==="control"?(
                <div style={{...fg,gridColumn:"1/-1"}}><label style={lbl}>¿Qué pasa con el control?</label>
                  <div style={{display:"grid",gridTemplateColumns:"repeat(3,1fr)",gap:6}}>{CTRL_SUBS.map(([s,d])=>{const on=f.subcategory===s;return <button key={s} type="button" onClick={()=>setFld("subcategory",s)} style={{padding:"8px 6px",borderRadius:8,cursor:"pointer",fontFamily:"inherit",border:"2px solid "+(on?"#1E3A5F":"#E4E7EC"),background:on?"#eff6ff":"#fff",textAlign:"center"}}><div style={{fontSize:13,fontWeight:700}}>{s}</div><div style={{fontSize:11,color:"#475467"}}>{d}</div></button>;})}</div>
                </div>
              ):(<>
              <div style={fg}><label style={lbl}>Tipo de problema</label><select style={selM} value={f.category} onChange={ev=>{const v=ev.target.value;const c=actCats.find(x=>x.name===v);setF(p=>({...p,category:v,subcategory:c?.subs[0]||""}));}}>{actCats.map(c=><option key={c.id}>{c.name}</option>)}</select></div>
              <div style={fg}><label style={lbl}>Detalle</label><select style={selM} value={f.subcategory} onChange={ev=>setFld("subcategory",ev.target.value)}>{(curCat?.subs||[]).map(s=><option key={s}>{s}</option>)}</select></div>
              </>)}
            </>
          )}
          {isAdmin&&tipo==="Administrativo"&&(
            <>
              <div style={fg}><label style={lbl}>Categoría</label><select style={selM} value={adminCat} onChange={ev=>{setAdminCat(ev.target.value);setAdminSub(ADMIN_CATS[ev.target.value][0]);}}>{adminCatList.map(c=><option key={c}>{c}</option>)}</select></div>
              <div style={fg}><label style={lbl}>Subcategoría</label><select style={selM} value={adminSub} onChange={ev=>setAdminSub(ev.target.value)}>{(ADMIN_CATS[adminCat]||[]).map(s=><option key={s}>{s}</option>)}</select></div>
            </>
          )}
          <div style={{...fg,gridColumn:"1/-1"}} data-err={errs.description?"1":"0"}>
            <label style={lbl}>Descripción *</label>
            <textarea style={{...inpM,height:tipo==="Administrativo"?120:96,resize:"vertical",fontFamily:"inherit",...bErr("description")}} value={f.description} onChange={ev=>setFld("description",ev.target.value)} placeholder={tipo==="Administrativo"?"Detalle administrativo...":que==="control"?"Ej: El control no abre el portón desde ayer; ya le cambié la pila.":"Ej: Hay una filtración en el techo del baño desde ayer, gotea cuando el vecino de arriba usa la ducha."}/>
            {errTxt("description")||(tipo==="Incidencia"&&<div style={{fontSize:11,color:descLen>=10?"#10b981":"#667085",marginTop:2}}>{descLen>=10?"✓ Suficiente detalle":"Qué pasa, desde cuándo y dónde exactamente."}</div>)}
          </div>

          {tipo==="Incidencia"?(
            <div style={{...fg,gridColumn:"1/-1"}}>
              <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap",padding:"10px 12px",borderRadius:8,background:PB[auto.p]||"#F9FAFB",border:"1px solid #E4E7EC"}}>
                <span style={{fontSize:12,color:"#475467"}}>Prioridad asignada automáticamente:</span>
                <PBadge p={auto.p}/>
                <span style={{fontSize:11,color:"#475467",flexBasis:"100%"}}>{auto.motivo}. {PRIO_HELP[auto.p]}</span>
              </div>
            </div>
          ):(
            <div style={{...fg,gridColumn:"1/-1"}}>
              <label style={lbl}>Prioridad</label>
              <div style={{display:"grid",gridTemplateColumns:mob?"1fr 1fr":"repeat(4,1fr)",gap:6}}>
                {[...PRIORITIES].reverse().map(p=>{
                  const on=f.priority===p;
                  return <button key={p} type="button" onClick={()=>setFld("priority",p)} style={{padding:mob?"10px 6px":"8px 6px",borderRadius:8,cursor:"pointer",fontSize:13,border:"2px solid "+(on?PC[p]:"#E4E7EC"),background:on?(PB[p]||"#f9fafb"):"#fff",color:on?PC[p]:"#475467",fontWeight:on?700:500}}>{p==="Emergencia"?"⚠ ":""}{p}</button>;
                })}
              </div>
            </div>
          )}

          {tipo==="Incidencia"&&(
            <>
              <div style={{...fg,gridColumn:"1/-1"}}>
                <label style={lbl}>Fotos <span style={{fontWeight:400,color:"#667085"}}>(opcional, ayudan a resolver más rápido)</span></label>
                <input ref={fileRef} type="file" accept="image/*" multiple style={{display:"none"}} onChange={handleFiles}/>
                <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
                  {prevs.map(pv=>(
                    <div key={pv.id} style={{position:"relative"}}>
                      <img src={pv.url} alt={pv.name} style={{...thumb,width:76,height:60}}/>
                      <button type="button" aria-label="Quitar foto" onClick={()=>setPrevs(pr=>pr.filter(x=>x.id!==pv.id))} style={{position:"absolute",top:-6,right:-6,background:"#ef4444",color:"#fff",border:"2px solid #fff",borderRadius:"50%",width:22,height:22,cursor:"pointer",fontSize:11,lineHeight:1,padding:0}}>✕</button>
                    </div>
                  ))}
                  {prevs.length<MAX_FOTOS&&(
                    <button type="button" onClick={()=>fileRef.current.click()} style={{border:"2px dashed #d1d5db",borderRadius:8,padding:prevs.length?"0 14px":"14px",height:prevs.length?60:"auto",flex:prevs.length?"0 0 auto":"1 1 100%",textAlign:"center",cursor:"pointer",background:"#F9FAFB",color:"#475467",fontSize:12}}>
                      {prevs.length?"+ Agregar":<><div style={{fontSize:24,marginBottom:4}}>📷</div>Toca para tomar o elegir fotos</>}
                    </button>
                  )}
                </div>
                {prevs.length>0&&<div style={{fontSize:11,color:"#667085",marginTop:4}}>{prevs.length} de {MAX_FOTOS} fotos</div>}
              </div>

              {secT("👤 Tus datos de contacto")}
              <div style={fg} data-err={errs.requesterName?"1":"0"}><label style={lbl}>Nombre *</label><input type="text" autoComplete="name" style={{...inpM,...bErr("requesterName")}} value={f.requesterName} onChange={ev=>setFld("requesterName",ev.target.value)}/>{errTxt("requesterName")}</div>
              <div style={fg} data-err={errs.requesterEmail?"1":"0"}><label style={lbl}>Correo *</label><input type="email" inputMode="email" autoComplete="email" autoCapitalize="none" style={{...inpM,...bErr("requesterEmail")}} value={f.requesterEmail} onChange={ev=>setFld("requesterEmail",ev.target.value)} placeholder="nombre@correo.com"/>{errTxt("requesterEmail")||<div style={{fontSize:11,color:"#667085",marginTop:2}}>Aquí te avisaremos del avance.</div>}</div>
              <div style={fg}><label style={lbl}>Teléfono <span style={{fontWeight:400,color:"#667085"}}>(opcional)</span></label><input type="tel" inputMode="tel" autoComplete="tel" style={inpM} value={f.requesterPhone} onChange={ev=>setFld("requesterPhone",ev.target.value)} placeholder="+56 9 ..."/></div>
              {!isAreaComun&&(
                <label htmlFor="acc" style={{...fg,gridColumn:"1/-1",display:"flex",gap:10,alignItems:"center",cursor:"pointer",padding:"10px 12px",borderRadius:8,border:"1px solid "+(f.accessPermission?"#86efac":"#E4E7EC"),background:f.accessPermission?"#f0fdf4":"#F9FAFB"}}>
                  <input type="checkbox" id="acc" style={{width:18,height:18,flexShrink:0}} checked={f.accessPermission} onChange={ev=>setFld("accessPermission",ev.target.checked)}/>
                  <span style={{fontSize:13}}>Autorizo el ingreso a mi departamento para revisar el problema<div style={{fontSize:11,color:"#667085"}}>Si no lo marcas, coordinaremos contigo antes de entrar.</div></span>
                </label>
              )}
            </>
          )}
        </div>
        <div style={{fontSize:11,color:"#667085",marginTop:8,lineHeight:1.4}}>🔒 Usamos tus datos solo para atender esta solicitud y avisarte de su avance. Los ve la administración y quien deba resolverla. <a href="/privacidad.html" target="_blank" rel="noreferrer" style={{color:"#3b82f6"}}>Política de privacidad</a></div>
        {Object.keys(errs).length>0&&<div style={{...alrt("error"),marginTop:6}}>Falta completar {Object.keys(errs).length===1?"un campo":Object.keys(errs).length+" campos"}. Revisa lo marcado en rojo.</div>}
        <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:10,flexDirection:mob?"column-reverse":"row"}}>
          <button style={{...BS(!mob),...(mob?{width:"100%",justifyContent:"center"}:{})}} onClick={cerrar} disabled={saving}>Cancelar</button>
          <button style={{...(tipo==="Administrativo"?BPu(!mob):BP(!mob)),...(mob?{width:"100%",justifyContent:"center",padding:"12px"}:{}),opacity:saving?.7:1}} onClick={submit} disabled={saving}>{saving?(prevs.length?"Subiendo fotos...":"Enviando..."):"Enviar solicitud"}</button>
        </div>
      </div>
    </div>
  );
}

// ── TasksView ──────────────────────────────────────────────────────────────
function TasksView({tasks,reqs,role,setTasks,deleteTask,showToast,mob,respAssign,onOpen}){
  const [fi,setFi]=useState({responsible:"",q:""});
  const [tab,setTab]=useState("pendientes");
  const validReqIds=new Set(reqs.map(r=>r.id));
  const base=tasks.filter(t=>validReqIds.has(t.requestId));
  const lista=t=>t.status==="Completada"||t.status==="Cancelada"||!!(t.informe||"").trim();
  const TABS=[
    {id:"pendientes",label:"Pendientes",f:t=>!lista(t)},
    {id:"vencidas",label:"Vencidas",f:t=>tareaPend(t)&&diffDue(t)<0},
    {id:"listas",label:"Completadas",f:lista},
    {id:"todas",label:"Todas",f:()=>true},
  ];
  const tabDef=TABS.find(t=>t.id===tab)||TABS[0];
  const q=fi.q.trim().toLowerCase();
  const fin=t=>t.dueDate?parseF(t.dueDate).getTime():Infinity;
  const visible=base.filter(t=>
    tabDef.f(t)&&
    (!fi.responsible||t.responsible===fi.responsible||t.ejecutor===fi.responsible)&&
    (!q||[t.title,t.responsible,t.ejecutor,(reqs.find(r=>r.id===t.requestId)||{}).code].filter(Boolean).join(" ").toLowerCase().includes(q))
  ).sort((a,b)=>fin(a)-fin(b));
  return(
    <div>
      <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:10}}>
        {TABS.map(t=>{
          const n=base.filter(t.f).length, on=tab===t.id, rojo=t.id==="vencidas"&&n>0;
          const col=rojo?"#D92D20":"#3b82f6";
          return <button key={t.id} onClick={()=>setTab(t.id)} style={{padding:mob?"8px 12px":"6px 12px",borderRadius:99,fontSize:12,cursor:"pointer",border:"1px solid "+(on?col:"#E4E7EC"),background:on?col:"#fff",color:on?"#fff":(rojo?col:"#475467"),fontWeight:on||rojo?600:400}}>{t.label} <span style={{opacity:.85}}>({n})</span></button>;
        })}
      </div>
      <div style={{...card,padding:12,marginBottom:12}}>
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
          <input style={{...inp,flex:"2 1 180px",minWidth:140}} placeholder="🔍 Buscar por título, persona o código..." value={fi.q} onChange={ev=>setFi(p=>({...p,q:ev.target.value}))}/>
          <select style={{...sel,flex:"1 1 140px",color:fi.responsible?"#101828":"#667085"}} value={fi.responsible} onChange={ev=>setFi(p=>({...p,responsible:ev.target.value}))}><option value="">Persona: todas</option>{(respAssign||[]).map(r=><option key={r}>{r}</option>)}</select>
        </div>
      </div>
      {visible.length===0?<Empty msg={q||fi.responsible?"Ninguna orden coincide con la búsqueda.":tab==="pendientes"?"No hay órdenes pendientes 🎉":tab==="vencidas"?"No hay órdenes vencidas ✓":"Sin órdenes"}/>:visible.map(t=>{
        const req=reqs.find(r=>r.id===t.requestId);
        const pend=tareaPend(t), dd=pend?diffDue(t):null;
        return(
          <div key={t.id} onClick={()=>req&&onOpen&&onOpen(req)} title={req&&onOpen?"Abrir solicitud "+req.code:""} style={{...card,borderLeft:"4px solid "+(dd!==null&&dd<0?"#ef4444":PC[t.priority]||"#E4E7EC"),marginBottom:8,padding:12,cursor:req&&onOpen?"pointer":"default"}}>
            <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
              <div style={{minWidth:0}}>
                <div style={{fontWeight:600,fontSize:13,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:mob?"normal":"nowrap"}}>{t.title}</div>
                {req&&<div style={{fontSize:11,color:"#3b82f6"}}>{req.code} · <span style={{color:"#667085"}}>{req.category}</span></div>}
                <div style={{fontSize:11,color:"#475467"}}>👤 {t.responsible||"Sin responsable"}{t.ejecutor&&" · 🔧 "+t.ejecutor}</div>
                <div style={{fontSize:11,marginTop:2,display:"flex",gap:6,flexWrap:"wrap",alignItems:"center"}}>
                  <span style={{color:"#667085"}}>{t.dueDate?"📅 "+fmtD(t.dueDate):"Sin fecha límite"}</span>
                  {dd!==null&&dd<0&&<span style={bdg("#ef4444","#fef2f2")}>Vencida hace {Math.abs(dd)} día{Math.abs(dd)===1?"":"s"}</span>}
                  {dd!==null&&dd>=0&&dd<=3&&<span style={bdg("#92400e","#fffbeb")}>{dd===0?"Vence hoy":"Vence en "+dd+" día"+(dd===1?"":"s")}</span>}
                  {!lista(t)&&<span style={{color:"#667085"}}>· falta informe</span>}
                </div>
              </div>
              <div style={{display:"flex",flexDirection:"column",gap:4,alignItems:"flex-end",flexShrink:0}}>
                <div style={{display:"flex",gap:4,flexWrap:"wrap",justifyContent:"flex-end"}}><PBadge p={t.priority}/><SBadge s={t.status}/></div>
                {can(role,"manageConfig")&&deleteTask&&(
                  <button style={BD(true)} onClick={async ev=>{ev.stopPropagation();if(await confirmar("¿Eliminar orden \""+t.title+"\"? Esta acción no se puede deshacer."))deleteTask(t.id);}}>🗑 Eliminar</button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── ResidenteReqs — vista del residente: sus solicitudes + órdenes vencidas sin informe ──
// Verificación del correo del residente: pide un código de 6 dígitos enviado por correo
function AccesoResidente({onOk}){
  const [email,setEmail]=useState(()=>getResLS().requesterEmail||"");
  const [paso,setPaso]=useState(1);
  const [codigo,setCodigo]=useState("");
  const [msg,setMsg]=useState(null);   // {t:"error"|"info",m}
  const [busy,setBusy]=useState(false);
  const llamar=async body=>{
    const res=await fetch(SITE_URL+"/api/residente-codigo",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    let j={}; try{ j=await res.json(); }catch(_){}
    return {...j,ok:res.ok&&j.ok,error:j.error};
  };
  const enviar=async()=>{
    const e=email.trim().toLowerCase();
    if(!/^\S+@\S+\.\S+$/.test(e)){setMsg({t:"error",m:"Escribe un correo válido."});return;}
    setBusy(true); setMsg(null);
    try{
      const r=await llamar({accion:"enviar",email:e});
      if(r.ok){setPaso(2);setCodigo("");setMsg({t:"info",m:"Te enviamos un código de 6 dígitos a "+e+". Revisa también la carpeta de spam."});}
      else setMsg({t:"error",m:r.error||"No se pudo enviar el código. Intenta de nuevo en unos minutos."});
    }catch(_){setMsg({t:"error",m:"No se pudo enviar el código. Revisa tu conexión."});}
    setBusy(false);
  };
  const verificar=async()=>{
    const c=codigo.replace(/\D/g,"");
    if(c.length!==6){setMsg({t:"error",m:"El código tiene 6 dígitos."});return;}
    setBusy(true); setMsg(null);
    try{
      const e=email.trim().toLowerCase();
      const r=await llamar({accion:"verificar",email:e,codigo:c});
      if(r.ok&&r.sesion){const a={email:e,hasta:r.hasta||Date.now()+30*86400000,sesion:r.sesion};setAcceso(a);onOk(a);}
      else setMsg({t:"error",m:r.error||"Código incorrecto."});
    }catch(_){setMsg({t:"error",m:"No se pudo verificar. Revisa tu conexión."});}
    setBusy(false);
  };
  return(
    <div style={{...card,maxWidth:420,margin:"0 auto 12px",padding:18}}>
      <div style={{fontWeight:700,fontSize:15,marginBottom:4}}>🔒 Ver mis solicitudes</div>
      <div style={{fontSize:12,color:"#475467",marginBottom:12}}>Para proteger tus datos, confirma que el correo es tuyo. Solo se pide una vez en este dispositivo.</div>
      {msg&&<div style={alrt(msg.t)}>{msg.m}</div>}
      {paso===1?(
        <>
          <label style={lbl}>Correo con el que ingresaste tus solicitudes</label>
          <input type="email" inputMode="email" autoComplete="email" autoCapitalize="none" style={{...inp,fontSize:16,padding:10,marginBottom:10}} value={email} onChange={ev=>setEmail(ev.target.value)} onKeyDown={ev=>ev.key==="Enter"&&enviar()} placeholder="nombre@correo.com"/>
          <button style={{...BP(false),width:"100%",justifyContent:"center",opacity:busy?.7:1}} onClick={enviar} disabled={busy}>{busy?"Enviando...":"Enviarme el código"}</button>
        </>
      ):(
        <>
          <label style={lbl}>Código de 6 dígitos</label>
          <input type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus style={{...inp,fontSize:22,padding:10,marginBottom:10,textAlign:"center",letterSpacing:6}} value={codigo} onChange={ev=>setCodigo(ev.target.value.replace(/\D/g,""))} onKeyDown={ev=>ev.key==="Enter"&&verificar()} placeholder="······"/>
          <button style={{...BP(false),width:"100%",justifyContent:"center",opacity:busy?.7:1}} onClick={verificar} disabled={busy}>{busy?"Verificando...":"Entrar"}</button>
          <div style={{display:"flex",justifyContent:"space-between",marginTop:10}}>
            <button style={BG(true)} onClick={()=>{setPaso(1);setMsg(null);}} disabled={busy}>← Cambiar correo</button>
            <button style={BG(true)} onClick={enviar} disabled={busy}>Reenviar código</button>
          </div>
        </>
      )}
    </div>
  );
}

function ResidenteReqs({reqs:reqsApp,tasks:tasksApp,session,onOpen,onNew,mob}){
  // Quien entra sin cuenta debe confirmar su correo con un código antes de ver solicitudes
  const conCuenta=!!session?.email&&!esInvitado(session);
  const [acc,setAcc]=useState(()=>conCuenta?{email:session.email}:getAcceso());
  const invitado=true; // siempre se trae del servidor: solo las solicitudes propias
  const [remoto,setRemoto]=useState(null);   // {solicitudes,tareas} traídas del servidor
  const [cargando,setCargando]=useState(false);
  const [errRem,setErrRem]=useState("");
  const cargar=async()=>{
    if(!acc) return;
    setCargando(true); setErrRem("");
    try{
      const body=conCuenta?{accion:"listar",idToken:await fbAuth.currentUser?.getIdToken()}:{accion:"listar",email:acc.email,sesion:acc.sesion};
      const r=await apiPost("/api/residente-codigo",body);
      if(r.ok) setRemoto({solicitudes:(r.solicitudes||[]).map(normReq),tareas:(r.tareas||[]).map(normTask)});
      else if(r.status===401&&!conCuenta){ setAcceso(null); setAcc(null); }
      else if(r.status===401) setErrRem("Tu sesión venció. Sal y vuelve a iniciar sesión.");
      else setErrRem(r.error||"No se pudieron cargar tus solicitudes.");
    }catch(_){ setErrRem("No se pudieron cargar tus solicitudes. Revisa tu conexión."); }
    setCargando(false);
  };
  useEffect(()=>{ if(invitado&&acc) cargar(); },[acc]);
  const reqs=invitado?(remoto?remoto.solicitudes:[]):reqsApp;
  const tasks=invitado?(remoto?remoto.tareas:[]):tasksApp;
  const email=(session?.email||(acc&&acc.email)||"").trim().toLowerCase();
  const hoy=new Date(); hoy.setHours(0,0,0,0);

  // Solicitudes que levantó este residente (por correo)
  const misReqs=email?reqs.filter(r=>(r.requesterEmail||"").trim().toLowerCase()===email):[];

  // Órdenes vencidas sin informe asociadas a sus solicitudes
  const misReqIds=new Set(misReqs.map(r=>r.id));
  const vencidas=tasks.filter(t=>{
    if(!t.dueDate||t.informe?.trim()||t.status==="Completada"||t.status==="Cancelada") return false;
    if(!misReqIds.has(t.requestId)) return false;
    return new Date(t.dueDate)<hoy;
  });

  if(invitado&&acc&&!remoto) return(
    <div style={{...card,textAlign:"center",padding:24}}>
      {cargando?<div style={{fontSize:13,color:"#475467"}}>Cargando tus solicitudes...</div>
        :<><div style={{...alrt("error"),textAlign:"left"}}>{errRem||"No se pudieron cargar tus solicitudes."}</div><button style={BP(true)} onClick={cargar}>Reintentar</button></>}
    </div>
  );
  if(invitado&&!acc) return(
    <div>
      <div style={{textAlign:"center",marginBottom:14}}><button style={BP(false)} onClick={onNew}>🚨 Reportar una incidencia</button></div>
      <AccesoResidente onOk={setAcc}/>
    </div>
  );

  return(
    <div>
      {vencidas.length>0&&(
        <div style={{background:"#fef2f2",border:"1px solid #fca5a5",borderRadius:10,padding:"12px 16px",marginBottom:16}}>
          <div style={{fontWeight:700,color:"#D92D20",fontSize:14,marginBottom:8}}>⚠ {vencidas.length} orden{vencidas.length>1?"es":""} vencida{vencidas.length>1?"s":""} sin informe</div>
          {vencidas.map(t=>{
            const req=reqs.find(r=>r.id===t.requestId);
            const dias=Math.ceil((hoy-new Date(t.dueDate))/86400000);
            return(
              <div key={t.id} style={{background:"#fff",borderRadius:8,padding:"8px 12px",marginBottom:6,borderLeft:"3px solid #ef4444",fontSize:13}}>
                <div style={{fontWeight:600}}>{t.title}</div>
                {req&&<div style={{color:"#3b82f6",fontSize:11}}>{req.code} — {req.category}</div>}
                <div style={{color:"#D92D20",fontSize:11,marginTop:2}}>Venció hace {dias} día{dias>1?"s":""} · Sin informe de cierre</div>
              </div>
            );
          })}
        </div>
      )}

      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}>
        <div style={{fontWeight:700,fontSize:15}}>Mis solicitudes ({misReqs.length})</div>
        <button style={BP(true)} onClick={onNew}>+ Nueva</button>
      </div>
      {invitado&&!conCuenta&&<div style={{fontSize:11,color:"#667085",marginBottom:10}}>Solicitudes de {email} · <span style={{color:"#3b82f6",cursor:"pointer"}} onClick={()=>{setAcceso(null);setAcc(null);}}>usar otro correo</span></div>}

      {misReqs.length===0
        ? <Empty msg="Aún no tienes solicitudes. Usa el botón + Nueva para reportar una incidencia."/>
        : misReqs.sort((a,b)=>new Date(b.createdAt)-new Date(a.createdAt)).map(r=>{
            const tareasReq=tasks.filter(t=>t.requestId===r.id);
            const venc=tareasReq.filter(t=>t.dueDate&&!t.informe?.trim()&&t.status!=="Completada"&&t.status!=="Cancelada"&&new Date(t.dueDate)<hoy);
            return(
              <div key={r.id} onClick={()=>onOpen(r)} style={{...card,marginBottom:8,padding:12,cursor:"pointer",borderLeft:"4px solid "+(SC[r.status]||"#E4E7EC")}}>
                <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
                  <div style={{minWidth:0}}>
                    <div style={{fontWeight:600,fontSize:13}}>{r.code} — {r.category}</div>
                    <div style={{fontSize:11,color:"#475467",marginTop:2}}>{r.description?.slice(0,80)}{r.description?.length>80?"…":""}</div>
                    <div style={{fontSize:11,color:"#667085",marginTop:2}}>📅 {fmtD(r.createdAt)}</div>
                    <div style={{fontSize:11,color:"#475467",marginTop:3}}>{sigPaso(r,"Residente",0)}</div>
                    {r.status==="Cerrada"&&!evalDe(r)&&<div style={{fontSize:11,color:"#1d4ed8",fontWeight:600,marginTop:2}}>Toca para decirnos si quedó resuelto →</div>}
                    {venc.length>0&&<div style={{fontSize:11,color:"#D92D20",marginTop:2}}>⚠ {venc.length} orden{venc.length>1?"es":""} vencida{venc.length>1?"s":""}</div>}
                  </div>
                  <div style={{flexShrink:0}}><SBadge s={r.status}/></div>
                </div>
              </div>
            );
          })
      }
      {(conCuenta||acc)&&<MisDatos session={session} acc={acc} mob={mob}/>}
    </div>
  );
}

// ── MisSolicitudes ─────────────────────────────────────────────────────────
function MisSolicitudes({tasks,reqs,session,role,onOpen,mob}){
  const nombre=session?.nombre||"";
  const email=session?.email||"";
  const [tabMS,setTabMS]=useState("ejecutor");
  const [selIds,setSelIds]=useState([]);
  const [filterSt,setFilterSt]=useState("");
  const [q,setQ]=useState("");

  const matchMe = (val) => val&&(val===nombre||val===email);

  // Tareas donde soy ejecutor
  const tareasEjecutor=tasks.filter(t=>matchMe(t.ejecutor));
  // Tareas donde soy responsable (aunque también sea ejecutor — se muestran en ambas)
  const tareasResponsable=tasks.filter(t=>matchMe(t.responsible));

  // Solicitudes únicas por grupo
  const reqIdsEjecutor=[...new Set(tareasEjecutor.map(t=>t.requestId))];
  const reqIdsResponsable=[...new Set(tareasResponsable.map(t=>t.requestId))];

  // Si no hay tareas, buscar también solicitudes asignadas directamente
  const reqsAsignadas=reqs.filter(r=>matchMe(r.assignedTo));
  const reqIdsAsignadas=reqsAsignadas.map(r=>r.id);
  const allReqIdsResponsable=[...new Set([...reqIdsResponsable,...reqIdsAsignadas])];

  const activeIds=tabMS==="ejecutor"?reqIdsEjecutor:allReqIdsResponsable;
  const activeTareas=tabMS==="ejecutor"?tareasEjecutor:tareasResponsable;

  const visibleReqs=reqs.filter(r=>
    activeIds.includes(r.id)&&
    (!filterSt||r.status===filterSt)&&
    (!q||(r.code+" "+r.category+" "+(r.description||"")).toLowerCase().includes(q.toLowerCase()))
  );

  const toggleSel=id=>setSelIds(p=>p.includes(id)?p.filter(x=>x!==id):[...p,id]);
  const toggleAll=()=>setSelIds(selIds.length===visibleReqs.length?[]:visibleReqs.map(r=>r.id));

  const tabs=[
    {id:"ejecutor",label:"Como Ejecutor ("+reqIdsEjecutor.length+")"},
    {id:"responsable",label:"Como Responsable ("+reqIdsResponsable.length+")"},
  ];

  return(
    <div>
      <Tabs tabs={tabs} active={tabMS} onChange={t=>{setTabMS(t);setSelIds([]);}} accent="#6366f1"/>

      {/* Resumen del rol */}
      <div style={{...card,background:tabMS==="ejecutor"?"#eef2ff":"#f0fdf4",border:"1px solid "+(tabMS==="ejecutor"?"#c7d2fe":"#86efac"),marginBottom:12}}>
        <div style={{fontWeight:600,fontSize:13,color:tabMS==="ejecutor"?"#4338ca":"#16a34a",marginBottom:4}}>
          {tabMS==="ejecutor"?"🔧 Eres el ejecutor de estas solicitudes":"👤 Eres el responsable de estas solicitudes"}
        </div>
        <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>
          <span style={bdg("#6366f1","#eef2ff")}>{activeTareas.filter(t=>{const r=reqs.find(x=>x.id===t.requestId);return r&&!["Cerrada","Rechazada"].includes(r.status);}).length} activas</span>
          <span style={bdg("#10b981","#f0fdf4")}>{activeTareas.filter(t=>t.status==="Completada").length} órdenes completadas</span>
          <span style={bdg("#ef4444","#fef2f2")}>{activeTareas.filter(t=>t.informe?.trim()).length} con informe</span>
        </div>
      </div>

      {/* Filtros */}
      <div style={{...card,padding:12,marginBottom:12}}>
        <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
          <input style={{...inp,flex:2,minWidth:100}} placeholder="Buscar..." value={q} onChange={ev=>setQ(ev.target.value)}/>
          <select style={{...sel,flex:1}} value={filterSt} onChange={ev=>setFilterSt(ev.target.value)}>
            <option value="">Todos los estados</option>
            {STATUSES.map(s=><option key={s}>{s}</option>)}
          </select>
          <span style={{fontSize:11,color:"#475467",flexShrink:0}}>{visibleReqs.length} solicitudes</span>
        </div>
        {visibleReqs.length>0&&(
          <div style={{marginTop:8,display:"flex",gap:6,alignItems:"center"}}>
            <button style={BS(true)} onClick={toggleAll}>
              {selIds.length===visibleReqs.length?"Deseleccionar todo":"Seleccionar todo"}
            </button>
            {selIds.length>0&&(
              <span style={bdg("#6366f1","#eef2ff")}>{selIds.length} seleccionada(s)</span>
            )}
          </div>
        )}
      </div>

      {/* Lista */}
      {visibleReqs.length===0?<Empty msg="Sin solicitudes en esta categoría"/>:(
        <div>{visibleReqs.map(r=>{
          const misOTs=activeTareas.filter(t=>t.requestId===r.id);
          const isSel=selIds.includes(r.id);
          return(
            <div key={r.id} style={{...card,borderLeft:"4px solid "+(isSel?"#6366f1":PC[r.priority]||"#E4E7EC"),marginBottom:8,background:isSel?"#eef2ff":"#fff",transition:"background .15s"}}>
              <div style={{display:"flex",gap:10,alignItems:"flex-start"}}>
                {/* Checkbox */}
                <div style={{paddingTop:2,flexShrink:0}}>
                  <input type="checkbox" checked={isSel} onChange={()=>toggleSel(r.id)} style={{width:16,height:16,cursor:"pointer",accentColor:"#6366f1"}}/>
                </div>
                {/* Info */}
                <div style={{flex:1,minWidth:0,cursor:"pointer"}} onClick={()=>onOpen(r)}>
                  <div style={{display:"flex",gap:8,alignItems:"center",flexWrap:"wrap",marginBottom:4}}>
                    <span style={{fontWeight:700,color:"#6366f1",fontSize:13}}>{r.code}</span>
                    <PBadge p={r.priority}/>
                    <SBadge s={r.status}/>
                  </div>
                  <div style={{fontSize:13,fontWeight:600,color:"#101828",marginBottom:2}}>{r.category} — {r.subcategory}</div>
                  <div style={{fontSize:11,color:"#475467",marginBottom:6}}>{r.description?.slice(0,80)}{r.description?.length>80?"...":""}</div>
                  {/* Mis órdenes en esta solicitud */}
                  {misOTs.map(t=>(
                    <div key={t.id} style={{background:"#F9FAFB",borderRadius:6,padding:"6px 10px",marginBottom:4,border:"1px solid #E4E7EC"}}>
                      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                        <div>
                          <span style={{fontSize:12,fontWeight:600}}>{t.title}</span>
                          <div style={{fontSize:12,color:"#475467",marginTop:1}}>
                            {tabMS==="ejecutor"?"🔧 Ejecutor":"👤 Responsable"} · {t.dueDate?("📅 "+fmtD(t.dueDate)):"Sin fecha"}
                          </div>
                        </div>
                        <div style={{display:"flex",gap:4,alignItems:"center",flexShrink:0}}>
                          <SBadge s={t.status}/>
                          {t.informe?.trim()&&<span style={bdg("#10b981","#f0fdf4")}>✓ Informe</span>}
                          {!t.informe?.trim()&&t.status!=="Completada"&&t.dueDate&&Math.ceil((new Date(t.dueDate)-new Date())/86400000)<=3&&(
                            <span style={bdg("#ef4444","#fef2f2")}>⚠ Vence pronto</span>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                  <div style={{fontSize:12,color:"#667085",marginTop:4}}>Torre {r.tower}{r.unit?" / Unidad "+r.unit:""} · {fmtD(r.createdAt)}</div>
                </div>
              </div>
            </div>
          );
        })}</div>
      )}

      {/* Acciones con seleccionados */}
      {selIds.length>0&&(
        <div style={{position:"fixed",bottom:20,left:"50%",transform:"translateX(-50%)",background:"#101828",borderRadius:12,padding:"12px 20px",display:"flex",gap:12,alignItems:"center",zIndex:500,boxShadow:"0 8px 24px rgba(0,0,0,.3)"}}>
          <span style={{color:"#fff",fontSize:13,fontWeight:600}}>{selIds.length} seleccionada(s)</span>
          <button style={BS(true)} onClick={()=>setSelIds([])}>Limpiar</button>
          <button style={BP(true)} onClick={()=>{const r=reqs.find(x=>x.id===selIds[0]);if(r)onOpen(r);}}>Ver detalle</button>
        </div>
      )}
    </div>
  );
}

// ── ProviderDash ───────────────────────────────────────────────────────────
function ProviderDash({role,mob,reqs,session}){
  const myReqs=reqs.filter(r=>r.assignedTo&&(r.assignedTo===session?.nombre||r.assignedTo===session?.email));
  return(
    <div>
      <div style={{...card,background:"#1E3A5F",marginBottom:16}}><div style={{color:"#fff",fontWeight:700,fontSize:16,marginBottom:4}}>Mis Trabajos Asignados</div><div style={{color:"#667085",fontSize:12}}>Asignados a {session?.nombre||"ti"}</div></div>
      <Grid cols={3} mob={mob}>
        <Kpi value={myReqs.filter(r=>!["Cerrada","Rechazada"].includes(r.status)).length} label="Activas" color="#3b82f6" mob={mob}/>
        <Kpi value={myReqs.filter(r=>r.status==="Resuelta").length} label="Resueltas" color="#10b981" mob={mob}/>
        <Kpi value={myReqs.filter(r=>r.status==="Cerrada").length} label="Cerradas" color="#6b7280" mob={mob}/>
      </Grid>
      {myReqs.length===0?<Empty msg="No tienes solicitudes asignadas"/>:(
        <div>{myReqs.map(r=>(
          <div key={r.id} style={{...card,borderLeft:"4px solid "+(PC[r.priority]||"#E4E7EC"),marginBottom:10,padding:14}}>
            <div style={{display:"flex",gap:8,flexWrap:"wrap",marginBottom:4}}><span style={{fontWeight:700,color:"#3b82f6"}}>{r.code}</span><PBadge p={r.priority}/><SBadge s={r.status}/></div>
            <div style={{fontWeight:600,fontSize:14,marginBottom:3}}>{r.category}</div>
            <div style={{fontSize:12,color:"#374151",marginTop:4}}>{r.description}</div>
          </div>
        ))}</div>
      )}
    </div>
  );
}

// ── Inspections ────────────────────────────────────────────────────────────
function Inspections({inspections,setInsp,reqs,setReqs,showToast,role,mob,towers}){
  const [sub,setSub]=useState("list");
  const [selIns,setSelIns]=useState(null);
  const readOnly=!can(role,"inspection");
  if(sub==="new") return <InspForm inspections={inspections} setInsp={setInsp} reqs={reqs} setReqs={setReqs} showToast={showToast} role={role} onBack={()=>setSub("list")} mob={mob} towers={towers}/>;
  if(sub==="detail"&&selIns){const ins=inspections.find(i=>i.id===selIns.id)||selIns;return <InspDetail inspection={normInsp(ins)} inspections={inspections} setInsp={setInsp} reqs={reqs} setReqs={setReqs} showToast={showToast} role={role} onBack={()=>setSub("list")} readOnly={readOnly} mob={mob}/>;}
  return(
    <div>
      <Grid cols={4} mob={mob}>
        <Kpi value={inspections.length} label="Total" color="#6366f1" mob={mob}/>
        <Kpi value={inspections.filter(i=>i.status==="Finalizada").length} label="Finalizadas" color="#10b981" mob={mob}/>
        <Kpi value={inspections.reduce((a,i)=>a+Object.values(i.items||{}).filter(v=>v.state==="Malo").length,0)} label="Malos" color="#ef4444" mob={mob}/>
        <Kpi value={inspections.reduce((a,i)=>a+Object.values(i.items||{}).filter(v=>v.state==="Regular").length,0)} label="Regulares" color="#f59e0b" mob={mob}/>
      </Grid>
      <div style={{...card,padding:12,marginBottom:12,display:"flex",justifyContent:"flex-end"}}>
        {!readOnly&&<button style={BP(true)} onClick={()=>setSub("new")}>+ Nueva inspección</button>}
      </div>
      {inspections.length===0?<Empty msg="Sin inspecciones"/>:(
        <div>{[...inspections].sort((a,b)=>new Date(b.date)-new Date(a.date)).map(ins=>{
          const mal=Object.values(ins.items||{}).filter(v=>v.state==="Malo").length;
          const reg=Object.values(ins.items||{}).filter(v=>v.state==="Regular").length;
          return(
            <div key={ins.id} style={{...card,padding:12,marginBottom:8,cursor:"pointer",borderLeft:"4px solid "+(ins.status==="Finalizada"?"#10b981":"#f59e0b")}} onClick={()=>{setSelIns(ins);setSub("detail");}}>
              <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
                <div><span style={{fontWeight:700,color:"#6366f1"}}>{ins.id}</span><div style={{fontSize:12,color:"#475467"}}>{ins.sector} - {fmtD(ins.date)}</div></div>
                <div style={{display:"flex",flexDirection:"column",gap:4,alignItems:"flex-end"}}>
                  <span style={bdg(ins.status==="Finalizada"?"#10b981":"#f59e0b",ins.status==="Finalizada"?"#f0fdf4":"#fffbeb")}>{ins.status}</span>
                  <div style={{display:"flex",gap:4}}>{mal>0&&<span style={bdg("#ef4444","#fef2f2")}>{mal} malos</span>}{reg>0&&<span style={bdg("#f59e0b","#fffbeb")}>{reg} reg.</span>}</div>
                </div>
              </div>
            </div>
          );
        })}</div>
      )}
    </div>
  );
}

function InspForm({inspections,setInsp,reqs,setReqs,showToast,role,onBack,mob,towers}){
  const nowStr=new Date().toISOString().slice(0,16);
  const towerSectors=(towers||[]).filter(t=>t.active).map(t=>t.label);
  const allSectors=[...towerSectors,...["Estacionamientos","Perimetro exterior","Jardines","Techumbres"].filter(s=>!towerSectors.includes(s))];
  const [meta,setMeta]=useState({date:nowStr,inspector:role,sector:allSectors[0]||"",conclusion:""});
  const [items,setItems]=useState(mkItems());
  const [actSec,setActSec]=useState("s1");
  const fileRef=useRef();
  const [pendImg,setPendImg]=useState(null);
  const setItem=(sid,name,field,val)=>{const k=sid+"_"+name;setItems(p=>({...p,[k]:{...p[k],[field]:val}}));};
  const getItem=(sid,name)=>items[sid+"_"+name]||{state:"",obs:"",urgency:"",images:[],reqId:null};
  const all=Object.values(items); const answered=all.filter(v=>v.state).length; const pct=Math.round((answered/all.length)*100);
  const handleImg=ev=>{if(!pendImg)return;const fi=ev.target.files[0];if(!fi)return;const rd=new FileReader();rd.onload=e2=>{const{sid,name}=pendImg;setItem(sid,name,"images",[...(getItem(sid,name).images||[]),e2.target.result]);};rd.readAsDataURL(fi);ev.target.value="";};
  const createReq=(sid,name)=>{const it=getItem(sid,name);const sec=CL_SECTIONS.find(s=>s.id===sid);const code=genCode(reqs,"SOL-");const now=new Date().toISOString();const pr=it.urgency==="Critica"?"Emergencia":it.urgency==="Alta"?"Alta":it.urgency==="Media"?"Media":"Baja";const nr=normReq({id:code,code,createdAt:now,requesterName:meta.inspector,requesterEmail:"admin@condo.cl",tower:"Comun",unit:meta.sector,category:"Espacios comunes",subcategory:sec?sec.label:"",description:"[Insp] "+name+": "+(it.obs||""),priority:pr,status:"Ingresada",assignedTo:"Sin asignar",history:[{date:now,user:meta.inspector,action:"Desde inspección",from:null,to:"Ingresada"}],dueDate:null,isUrgent:it.urgency==="Critica"});setReqs(p=>[nr,...p]);setItem(sid,name,"reqId",code);showToast("Solicitud "+code+" creada");};
  const save=st=>{if(!meta.sector||!meta.inspector){showToast("Complete sector e inspector","error");return;}if(st==="Finalizada"&&!meta.conclusion.trim()){showToast("Ingrese conclusión","error");return;}const code=genCode(inspections,"INS-");setInsp(p=>[{id:code,date:meta.date,inspector:meta.inspector,sector:meta.sector,status:st,conclusion:meta.conclusion,items},...p]);showToast(st==="Finalizada"?"Inspección finalizada":"Borrador guardado");onBack();};
  const secIdx=CL_SECTIONS.findIndex(s=>s.id===actSec); const sec=CL_SECTIONS[secIdx];
  return(
    <div>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:12}}><button style={BS(true)} onClick={onBack}>← Volver</button><div style={{fontWeight:700,fontSize:mob?15:18}}>Nueva Inspección</div></div>
      <div style={card}><div style={{display:"grid",gridTemplateColumns:mob?"1fr":"1fr 1fr 1fr",gap:10}}><div style={fg}><label style={lbl}>Fecha</label><input type="datetime-local" style={inp} value={meta.date} onChange={ev=>setMeta(p=>({...p,date:ev.target.value}))}/></div><div style={fg}><label style={lbl}>Inspector</label><input style={inp} value={meta.inspector} onChange={ev=>setMeta(p=>({...p,inspector:ev.target.value}))}/></div><div style={fg}><label style={lbl}>Sector</label><select style={sel} value={meta.sector} onChange={ev=>setMeta(p=>({...p,sector:ev.target.value}))}>{allSectors.map(s=><option key={s}>{s}</option>)}</select></div></div></div>
      <div style={{...card,padding:14,marginBottom:12}}>
        <div style={{display:"flex",justifyContent:"space-between",marginBottom:6}}><div style={{fontWeight:600,fontSize:12}}>Progreso: {answered}/{all.length}</div><div style={{display:"flex",gap:6}}><span style={bdg("#10b981","#f0fdf4")}>{all.filter(v=>v.state==="Bueno").length} ok</span><span style={bdg("#f59e0b","#fffbeb")}>{all.filter(v=>v.state==="Regular").length} reg.</span><span style={bdg("#ef4444","#fef2f2")}>{all.filter(v=>v.state==="Malo").length} malos</span></div></div>
        <div style={{height:7,background:"#F2F4F7",borderRadius:99}}><div style={{height:7,background:pct===100?"#10b981":"#3b82f6",borderRadius:99,width:pct+"%",transition:"width .3s"}}/></div>
      </div>
      <div style={{display:"flex",gap:6,overflowX:"auto",marginBottom:12,paddingBottom:4}}>
        {CL_SECTIONS.map(s=>{const sm=s.items.map(n=>getItem(s.id,n)).filter(v=>v.state==="Malo").length;return <button key={s.id} style={actSec===s.id?BP(true):BS(true)} onClick={()=>setActSec(s.id)}>{s.label.split(" ")[0]}{sm>0?" ["+sm+"]":""}</button>;})}
      </div>
      <input ref={fileRef} type="file" accept="image/*" style={{display:"none"}} onChange={handleImg}/>
      {sec&&(
        <div style={card}>
          <div style={{fontWeight:700,fontSize:14,marginBottom:12}}>{sec.label}</div>
          {sec.items.map(name=>{
            const it=getItem(sec.id,name); const isMalo=it.state==="Malo";
            return(
              <div key={name} style={{borderBottom:"1px solid #F2F4F7",paddingBottom:12,marginBottom:12}}>
                <div style={{fontWeight:600,fontSize:12,marginBottom:6}}>{name}</div>
                <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:6}}>
                  {ITEM_STATES.map(s=><button key={s} onClick={()=>setItem(sec.id,name,"state",s)} style={{padding:"3px 10px",borderRadius:99,fontSize:11,fontWeight:600,cursor:"pointer",border:"2px solid "+(it.state===s?ITEM_COLOR[s]:"#E4E7EC"),background:it.state===s?ITEM_COLOR[s]+"22":"#f9fafb",color:it.state===s?ITEM_COLOR[s]:"#6b7280"}}>{s}</button>)}
                </div>
                {it.state&&it.state!=="No aplica"&&(
                  <div style={{display:"flex",gap:8,marginBottom:6}}>
                    <input style={{...inp,flex:1,fontSize:12}} placeholder="Observación..." value={it.obs} onChange={ev=>setItem(sec.id,name,"obs",ev.target.value)}/>
                    {isMalo&&<select style={{...sel,width:110,fontSize:12}} value={it.urgency} onChange={ev=>setItem(sec.id,name,"urgency",ev.target.value)}><option value="">Urgencia...</option>{URGENCY_LEVELS.map(u=><option key={u}>{u}</option>)}</select>}
                  </div>
                )}
                {(it.state==="Malo"||it.state==="Regular")&&(
                  <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}>
                    <button style={BS(true)} onClick={()=>{setPendImg({sid:sec.id,name});fileRef.current.click();}}>Foto</button>
                    {(it.images||[]).map((img,i)=><img key={i} src={img} alt="" style={{...thumb,width:50,height:40}}/>)}
                    {isMalo&&!it.reqId&&<button style={BD(true)} onClick={()=>createReq(sec.id,name)}>+ Solicitud</button>}
                    {isMalo&&it.reqId&&<span style={bdg("#10b981","#f0fdf4")}>✓ {it.reqId}</span>}
                  </div>
                )}
              </div>
            );
          })}
          <div style={{display:"flex",justifyContent:"space-between",marginTop:8}}>
            {secIdx>0&&<button style={BS(true)} onClick={()=>setActSec(CL_SECTIONS[secIdx-1].id)}>← Anterior</button>}
            {secIdx<CL_SECTIONS.length-1&&<button style={{...BP(true),marginLeft:"auto"}} onClick={()=>setActSec(CL_SECTIONS[secIdx+1].id)}>Siguiente →</button>}
          </div>
        </div>
      )}
      <div style={card}>
        <label style={lbl}>Conclusión general *</label>
        <textarea style={{...inp,height:80,resize:"vertical"}} placeholder="Resuma los hallazgos..." value={meta.conclusion} onChange={ev=>setMeta(p=>({...p,conclusion:ev.target.value}))}/>
        <div style={{display:"flex",gap:8,marginTop:10,justifyContent:"flex-end"}}>
          <button style={BS(true)} onClick={()=>save("Borrador")}>Guardar borrador</button>
          <button style={BP(true)} onClick={()=>save("Finalizada")}>Finalizar</button>
        </div>
      </div>
    </div>
  );
}

function InspDetail({inspection,inspections,setInsp,reqs,setReqs,showToast,role,onBack,readOnly,mob}){
  const [tab,setTab]=useState("resumen");
  const safeItems=inspection.items||mkItems();
  const allEntries=Object.entries(safeItems);
  const malos=allEntries.filter(en=>en[1].state==="Malo");
  const regs=allEntries.filter(en=>en[1].state==="Regular");
  const bues=allEntries.filter(en=>en[1].state==="Bueno");
  const createReq=(key,it)=>{if(it.reqId){showToast("Ya existe","error");return;}const parts=key.split("_");const sid=parts[0];const name=parts.slice(1).join("_");const sec=CL_SECTIONS.find(s=>s.id===sid);const code=genCode(reqs,"SOL-");const now=new Date().toISOString();const pr=it.urgency==="Critica"?"Emergencia":it.urgency==="Alta"?"Alta":it.urgency==="Media"?"Media":"Baja";const nr=normReq({id:code,code,createdAt:now,requesterName:inspection.inspector,requesterEmail:"admin@condo.cl",tower:"Comun",unit:inspection.sector,category:"Espacios comunes",subcategory:sec?sec.label:"",description:"["+inspection.id+"] "+name+": "+(it.obs||""),priority:pr,status:"Ingresada",assignedTo:"Sin asignar",history:[{date:now,user:inspection.inspector,action:"Desde inspección",from:null,to:"Ingresada"}],dueDate:null,isUrgent:it.urgency==="Critica"});setReqs(p=>[nr,...p]);setInsp(p=>p.map(i=>i.id!==inspection.id?i:{...i,items:{...i.items,[key]:{...i.items[key],reqId:code}}}));showToast("Solicitud "+code+" creada");};
  const tabs=[{id:"resumen",label:"Resumen"},{id:"hallazgos",label:"Hallazgos ("+(malos.length+regs.length)+")"},{id:"checklist",label:"Checklist"}];
  return(
    <div>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:12,flexWrap:"wrap"}}>
        <button style={BS(true)} onClick={onBack}>← Volver</button>
        <div style={{flex:1}}><span style={{fontWeight:700,fontSize:mob?15:18}}>{inspection.id}</span><span style={{...bdg(inspection.status==="Finalizada"?"#10b981":"#f59e0b",inspection.status==="Finalizada"?"#f0fdf4":"#fffbeb"),marginLeft:8}}>{inspection.status}</span><div style={{fontSize:11,color:"#475467"}}>{inspection.sector} - {fmt(inspection.date)}</div></div>
      </div>
      <Tabs tabs={tabs} active={tab} onChange={setTab} accent="#6366f1"/>
      {tab==="resumen"&&<div><Grid cols={4} mob={mob}><Kpi value={bues.length+regs.length+malos.length} label="Revisados" color="#3b82f6" mob={mob}/><Kpi value={bues.length} label="Buenos" color="#10b981" mob={mob}/><Kpi value={regs.length} label="Regulares" color="#f59e0b" mob={mob}/><Kpi value={malos.length} label="Malos" color="#ef4444" mob={mob}/></Grid><div style={card}><p style={{fontSize:13,margin:0}}>{inspection.conclusion||"Sin conclusión."}</p></div></div>}
      {tab==="hallazgos"&&(
        <div>
          {malos.length+regs.length===0?<Empty msg="Sin hallazgos"/>:[...malos,...regs].map(entry=>{
            const key=entry[0]; const it=entry[1];
            const parts=key.split("_"); const name=parts.slice(1).join("_");
            const isMalo=it.state==="Malo";
            return(
              <div key={key} style={{...card,borderLeft:"4px solid "+(isMalo?"#ef4444":"#f59e0b"),padding:12,marginBottom:8}}>
                <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
                  <div><div style={{fontWeight:600,fontSize:13}}>{name}</div>{it.obs&&<p style={{fontSize:12,margin:"4px 0 0"}}>{it.obs}</p>}</div>
                  <span style={bdg(ITEM_COLOR[it.state],ITEM_COLOR[it.state]+"22")}>{it.state}</span>
                </div>
                <div style={{display:"flex",gap:6,marginTop:8}}>
                  {(it.images||[]).map((img,i)=><img key={i} src={img} alt="" style={{...thumb,width:54,height:42}}/>)}
                  {it.reqId?<span style={bdg("#10b981","#f0fdf4")}>✓ {it.reqId}</span>:(isMalo&&!readOnly&&<button style={BD(true)} onClick={()=>createReq(key,it)}>+ Solicitud</button>)}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {tab==="checklist"&&(
        <div>{CL_SECTIONS.map(sec=>(
          <div key={sec.id} style={{...card,marginBottom:8}}>
            <div style={{fontWeight:700,fontSize:13,marginBottom:8}}>{sec.label}</div>
            <table style={tbl}><thead><tr>{["Item","Estado","Obs","Solicitud"].map(h=><th key={h} style={thS}>{h}</th>)}</tr></thead>
            <tbody>{sec.items.map(name=>{const it=safeItems[sec.id+"_"+name]||{};return(<tr key={name}><td style={tdS}>{name}</td><td style={tdS}>{it.state?<span style={bdg(ITEM_COLOR[it.state]||"#667085",(ITEM_COLOR[it.state]||"#667085")+"22")}>{it.state}</span>:"---"}</td><td style={tdS}><span style={{fontSize:12,color:"#475467"}}>{it.obs||"---"}</span></td><td style={tdS}>{it.reqId?<span style={bdg("#10b981","#f0fdf4")}>{it.reqId}</span>:"---"}</td></tr>);})}</tbody></table>
          </div>
        ))}</div>
      )}
    </div>
  );
}

// ── InvView ────────────────────────────────────────────────────────────────
function InvView({inventory,setInv,reqs,role,showToast,mob}){
  const [fi,setFi]=useState({cat:"",q:"",low:false});
  const [showForm,setShowForm]=useState(false);
  const [editItem,setEditItem]=useState(null);
  const [movement,setMov]=useState(null);
  const readOnly=can(role,"inventoryRead")&&!can(role,"inventory");
  if(!can(role,"inventory")&&!can(role,"inventoryRead")) return <Empty msg="Sin acceso"/>;
  const visible=inventory.filter(i=>(!fi.cat||i.category===fi.cat)&&(!fi.q||(i.name+" "+i.category).toLowerCase().includes(fi.q.toLowerCase()))&&(!fi.low||i.stock<i.minStock));
  const lowStock=inventory.filter(i=>i.stock<i.minStock).length;
  const saveItem=item=>{if(editItem){setInv(p=>p.map(i=>i.id===item.id?item:i));}else{setInv(p=>[...p,{...item,id:"inv"+uid()}]);}showToast("Guardado");setShowForm(false);setEditItem(null);};
  const adjStock=(id,delta)=>{setInv(p=>p.map(i=>i.id===id?{...i,stock:Math.max(0,i.stock+delta)}:i));showToast("Stock actualizado");setMov(null);};
  return(
    <div>
      <Grid cols={4} mob={mob}>
        <Kpi value={inventory.length} label="Total" color="#6366f1" mob={mob}/>
        <Kpi value={lowStock} label="Stock crítico" color="#ef4444" mob={mob}/>
        <Kpi value={inventory.filter(i=>i.stock>=i.minStock).length} label="Stock OK" color="#10b981" mob={mob}/>
        <Kpi value={"$"+inventory.reduce((s,i)=>s+(i.stock*i.cost),0).toLocaleString("es-CL")} label="Valor total" color="#3b82f6" mob={mob}/>
      </Grid>
      {lowStock>0&&<div style={{...card,background:"#fef2f2",border:"1px solid #fca5a5",display:"flex",alignItems:"center",gap:10,cursor:"pointer",marginBottom:12}} onClick={()=>setFi(p=>({...p,low:true}))}><span style={{fontWeight:700,color:"#D92D20"}}>⚠</span><strong style={{color:"#D92D20"}}>{lowStock} insumo(s) bajo el mínimo</strong></div>}
      <div style={{...card,padding:12,marginBottom:12}}>
        <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
          <input style={{...inp,flex:2,minWidth:120}} placeholder="Buscar..." value={fi.q} onChange={ev=>setFi(p=>({...p,q:ev.target.value}))}/>
          <select style={{...sel,flex:1}} value={fi.cat} onChange={ev=>setFi(p=>({...p,cat:ev.target.value}))}><option value="">Todas las categorías</option>{INV_CATS.map(c=><option key={c}>{c}</option>)}</select>
          {!readOnly&&<button style={BP(true)} onClick={()=>{setEditItem(null);setShowForm(true);}}>+ Agregar</button>}
        </div>
      </div>
      {visible.length===0?<Empty msg="Sin insumos"/>:(
        <div>{visible.map(item=>{
          const low=item.stock<item.minStock;
          return(
            <div key={item.id} style={{...card,borderLeft:"4px solid "+(low?"#ef4444":"#10b981"),padding:12,marginBottom:8}}>
              <div style={{display:"flex",justifyContent:"space-between",gap:8}}>
                <div style={{flex:1}}><div style={{fontWeight:600,fontSize:13}}>{item.name}</div><div style={{fontSize:11,color:"#475467"}}>{item.category} - {item.location}</div></div>
                <div style={{textAlign:"right"}}><div style={{fontWeight:700,fontSize:16,color:low?"#ef4444":"#101828"}}>{item.stock} <span style={{fontSize:11,fontWeight:400}}>{item.unit}</span></div><div style={{fontSize:12,color:"#667085"}}>min: {item.minStock}</div></div>
              </div>
              {!readOnly&&(
                <div style={{display:"flex",gap:6,marginTop:10,flexWrap:"wrap"}}>
                  <button style={BS(true)} onClick={()=>setMov({item,dir:1})}>+ Stock</button>
                  <button style={BS(true)} onClick={()=>setMov({item,dir:-1})}>- Stock</button>
                  <button style={BG(true)} onClick={()=>{setEditItem(item);setShowForm(true);}}>Editar</button>
                  <button style={BG(true)} onClick={()=>setInv(p=>p.filter(i=>i.id!==item.id))}>Eliminar</button>
                </div>
              )}
            </div>
          );
        })}</div>
      )}
      {showForm&&<InvForm item={editItem} onSave={saveItem} onClose={()=>{setShowForm(false);setEditItem(null);}}/>}
      {movement&&<StockModal data={movement} onConfirm={adjStock} onClose={()=>setMov(null)}/>}
    </div>
  );
}

function InvForm({item,onSave,onClose}){
  const [f,setF]=useState({name:"",category:INV_CATS[0],unit:INV_UNITS[0],stock:0,minStock:1,location:"Bodega",cost:0,...(item||{})});
  return(
    <div style={MSt}><div style={{background:"#fff",borderRadius:12,width:"100%",maxWidth:500,padding:"20px",marginTop:16}}>
      <div style={{display:"flex",justifyContent:"space-between",marginBottom:16}}><h3 style={{margin:0,fontSize:15}}>{item?"Editar":"Nuevo"} insumo</h3><button style={BG(true)} onClick={onClose}>✕</button></div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
        <div style={{...fg,gridColumn:"1/-1"}}><label style={lbl}>Nombre *</label><input style={inp} value={f.name} onChange={ev=>setF(p=>({...p,name:ev.target.value}))}/></div>
        <div style={fg}><label style={lbl}>Categoría</label><select style={sel} value={f.category} onChange={ev=>setF(p=>({...p,category:ev.target.value}))}>{INV_CATS.map(c=><option key={c}>{c}</option>)}</select></div>
        <div style={fg}><label style={lbl}>Unidad</label><select style={sel} value={f.unit} onChange={ev=>setF(p=>({...p,unit:ev.target.value}))}>{INV_UNITS.map(u=><option key={u}>{u}</option>)}</select></div>
        <div style={fg}><label style={lbl}>Stock actual</label><input type="number" min="0" style={inp} value={f.stock} onChange={ev=>setF(p=>({...p,stock:Math.max(0,+ev.target.value)}))}/></div>
        <div style={fg}><label style={lbl}>Stock mínimo</label><input type="number" min="0" style={inp} value={f.minStock} onChange={ev=>setF(p=>({...p,minStock:Math.max(0,+ev.target.value)}))}/></div>
        <div style={fg}><label style={lbl}>Costo unit.</label><input type="number" min="0" style={inp} value={f.cost} onChange={ev=>setF(p=>({...p,cost:Math.max(0,+ev.target.value)}))}/></div>
        <div style={fg}><label style={lbl}>Ubicación</label><input style={inp} value={f.location} onChange={ev=>setF(p=>({...p,location:ev.target.value}))}/></div>
      </div>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:8}}><button style={BS(true)} onClick={onClose}>Cancelar</button><button style={BP(true)} onClick={()=>{if(!f.name.trim())return;onSave(f);}}>Guardar</button></div>
    </div></div>
  );
}

function StockModal({data,onConfirm,onClose}){
  const [qty,setQty]=useState(1);
  const isIn=data.dir>0; const max=isIn?9999:data.item.stock; const safeQty=Math.min(Math.max(1,qty),max);
  return(
    <div style={MSt}><div style={{background:"#fff",borderRadius:12,width:"100%",maxWidth:380,padding:"20px",marginTop:16}}>
      <h3 style={{margin:"0 0 12px",fontSize:15}}>{isIn?"Ingreso":"Egreso"} - {data.item.name}</h3>
      <div style={{...alrt(isIn?"success":"error"),marginBottom:12}}>Stock actual: <strong>{data.item.stock} {data.item.unit}</strong></div>
      <div style={fg}><label style={lbl}>Cantidad</label><input type="number" min="1" max={max} style={inp} value={qty} onChange={ev=>setQty(Math.max(1,+ev.target.value))}/></div>
      <div style={{fontSize:12,color:"#475467",marginBottom:12}}>Resultante: <strong>{data.item.stock+(isIn?safeQty:-safeQty)} {data.item.unit}</strong></div>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}>
        <button style={BS(true)} onClick={onClose}>Cancelar</button>
        {isIn
          ?<button style={BSu(true)} onClick={()=>onConfirm(data.item.id,safeQty)}>Confirmar ingreso</button>
          :<button style={BD(true)} disabled={qty>data.item.stock} onClick={()=>onConfirm(data.item.id,-safeQty)}>Confirmar egreso</button>
        }
      </div>
    </div></div>
  );
}

// ── EmailsView ─────────────────────────────────────────────────────────────
function EmailsView({logs,setEmails,role}){
  const [q,setQ]=useState("");
  const visible=[...logs].sort((a,b)=>new Date(b.date)-new Date(a.date)).filter(lg=>!q||((lg.to||"")+(lg.subject||"")).toLowerCase().includes(q.toLowerCase()));
  return(
    <div>
      <div style={{...card,padding:12,marginBottom:12,display:"flex",gap:8}}>
        <input style={{...inp,flex:1}} placeholder="Buscar..." value={q} onChange={ev=>setQ(ev.target.value)}/>
        {can(role,"manageConfig")&&logs.length>0&&(
          <button style={BD(true)} onClick={async ()=>{if(await confirmar("¿Eliminar todos?"))setEmails([]);}}>🗑 Limpiar</button>
        )}
      </div>
      <div style={card}>
        <div style={{display:"flex",justifyContent:"space-between",marginBottom:10}}>
          <div style={{fontWeight:600,fontSize:13}}>Bandeja</div>
          <span style={bdg("#10b981","#f0fdf4")}>{logs.length} enviados</span>
        </div>
        {visible.length===0?<Empty msg="Sin correos"/>:visible.map((lg,i)=>(
          <div key={lg.id||i} style={{borderBottom:"1px solid #F2F4F7",padding:"10px 0"}}>
            <div style={{display:"flex",gap:6,alignItems:"center",marginBottom:3,flexWrap:"wrap"}}>
              <span style={{fontWeight:600,fontSize:12,flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{lg.subject}</span>
              <span style={bdg("#6366f1","#eef2ff")}>{lg.type}</span>
              {can(role,"manageConfig")&&<button style={{...BG(true),padding:"2px 6px",fontSize:11,color:"#ef4444"}} onClick={()=>setEmails(p=>p.filter(x=>x.id!==lg.id))}>🗑</button>}
            </div>
            <div style={{fontSize:12,color:"#475467"}}>{lg.to} - {fmt(lg.date)}</div>
            <div style={{fontSize:11,background:"#F9FAFB",padding:"4px 8px",borderRadius:4,marginTop:4}}>{lg.body}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Reports ────────────────────────────────────────────────────────────────
function Reports({reqs,tasks,inventory,mob}){
  const [per,setPer]=useState("todo");
  const PERIODOS=[{id:"30",label:"30 días"},{id:"90",label:"90 días"},{id:"365",label:"12 meses"},{id:"todo",label:"Todo"}];
  const desde=per==="todo"?null:new Date(Date.now()-parseInt(per,10)*86400000);
  // Solicitudes creadas dentro del período elegido
  const rq=desde?reqs.filter(r=>r.createdAt&&new Date(r.createdAt)>=desde):reqs;
  const cerradas=rq.filter(r=>r.status==="Cerrada");
  const abiertas=rq.filter(esAbierta);
  const avgGlobal=promDias(cerradas);
  const pctCierre=rq.length?Math.round(cerradas.length/rq.length*100):0;

  // Cumplimiento de plazos: cerradas dentro del plazo de su prioridad
  const conPlazo=cerradas.filter(r=>enPlazo(r)!==null);
  const nEnPlazo=conPlazo.filter(r=>enPlazo(r)).length;
  const pctPlazo=pct(nEnPlazo,conPlazo.length);
  const abFuera=abiertas.filter(fueraPlazo);
  const slaPrio=PRIORITIES.map(p=>{
    const c=conPlazo.filter(r=>r.priority===p);
    return {p,total:c.length,ok:c.filter(r=>enPlazo(r)).length,fuera:abFuera.filter(r=>r.priority===p).length};
  });
  // Tiempo hasta asignar responsable
  const hAsig=promNum(rq.map(horasAsignar));
  // Ley 21.442 art. 18: respondidas dentro de 20 días
  const conResp=rq.filter(r=>respondidaEnPlazo(r)!==null);
  const nRespOk=conResp.filter(r=>respondidaEnPlazo(r)).length;
  const pctLegal=pct(nRespOk,conResp.length);
  const legalVenc=rq.filter(r=>porResponder(r)&&diasLegal(r)<0).length;
  const nAsig=rq.filter(r=>horasAsignar(r)!==null).length;
  // Evaluación del residente
  const evaluadas=cerradas.filter(r=>evalDe(r));
  const nSi=evaluadas.filter(r=>evalDe(r).resuelto).length;
  const pctSi=pct(nSi,evaluadas.length);

  // Tendencia: siempre los últimos 6 meses (no depende del filtro)
  const tendencia=ultMeses(6).map(m=>({
    label:m.label,
    creadas:reqs.filter(r=>mesKey(r.createdAt)===m.key).length,
    cerradas:reqs.filter(r=>{const f=r.status==="Cerrada"?fechaCierre(r):null;return f&&mesKey(f)===m.key;}).length,
  }));
  const maxTend=Math.max(...tendencia.map(m=>Math.max(m.creadas,m.cerradas)),1);

  // Por categoría (se toman de los datos, así aparecen también las categorías creadas en Configuración)
  const catNames=[...new Set(rq.map(r=>r.category||"Sin categoría"))];
  const catStats=catNames.map(c=>{
    const rCat=rq.filter(r=>(r.category||"Sin categoría")===c);
    return {c,total:rCat.length,abiertas:rCat.filter(esAbierta).length,avg:promDias(rCat.filter(r=>r.status==="Cerrada"))};
  }).sort((a,b)=>b.total-a.total);
  const maxCat=Math.max(...catStats.map(x=>x.total),1);

  // Responsables: solicitudes asignadas + órdenes vencidas sin informe
  const respMap={};
  const R=n=>respMap[n]||(respMap[n]={asignadas:0,cerradas:0,pendientes:0,ordVenc:0,lista:[]});
  rq.forEach(r=>{
    if(!r.assignedTo||r.assignedTo==="Sin asignar") return;
    const s=R(r.assignedTo); s.asignadas++;
    if(r.status==="Cerrada"){s.cerradas++;s.lista.push(r);}
    else if(esAbierta(r)) s.pendientes++;
  });
  tasks.forEach(t=>{ if(t.responsible&&tareaPend(t)&&diffDue(t)<0) R(t.responsible).ordVenc++; });
  const respArr=Object.entries(respMap).sort((a,b)=>(b[1].asignadas-a[1].asignadas)||(b[1].ordVenc-a[1].ordVenc));

  // Órdenes de trabajo (estado actual)
  const ordPend=tasks.filter(tareaPend);
  const ordVenc=ordPend.filter(t=>diffDue(t)<0).length;
  const ordPorVencer=ordPend.filter(t=>diffDue(t)>=0&&diffDue(t)<=3).length;
  const ordComp=tasks.filter(t=>t.status==="Completada"||(t.informe||"").trim()).length;
  const ordSinFecha=tasks.filter(t=>!t.dueDate&&!(t.informe||"").trim()&&t.status!=="Completada"&&t.status!=="Cancelada").length;

  const sinAsignar=abiertas.filter(r=>!r.assignedTo||r.assignedTo==="Sin asignar").sort(ordPrioridad);
  const stockCrit=inventory.filter(i=>i.stock<i.minStock).length;

  const exportCSV=()=>{
    const esc=v=>'"'+String(v==null?"":v).replace(/"/g,'""')+'"';
    const num=d=>d===null?"":String(Math.round(d*10)/10).replace(".",",");
    const head=["Código","Fecha ingreso","Categoría","Subcategoría","Prioridad","Estado","Responsable","Fecha cierre","Días resolución","Días abierta","Plazo","Dentro de plazo","Horas hasta asignar","Residente confirma","Respondida en 20 días (Ley 21.442)"];
    const rows=rq.map(r=>{const f=r.status==="Cerrada"?fechaCierre(r):null;return [r.code,fmtD(r.createdAt),r.category,r.subcategory,r.priority,r.status,r.assignedTo,f?fmtD(f):"",num(r.status==="Cerrada"?diasCierre(r):null),esAbierta(r)?diasAbierta(r):"",slaTxt(r.priority),r.status==="Cerrada"?(enPlazo(r)===null?"":enPlazo(r)?"Sí":"No"):(fueraPlazo(r)?"No (abierta)":""),num(horasAsignar(r)),r.status==="Cerrada"&&evalDe(r)?(evalDe(r).resuelto?"Sí":"No"):"",porResponder(r)?(diasLegal(r)<0?"No (sin respuesta)":"Pendiente"):(respondidaEnPlazo(r)===null?"":respondidaEnPlazo(r)?"Sí":"No")];});
    const csv="﻿"+[head,...rows].map(l=>l.map(esc).join(";")).join("\r\n");
    const a=document.createElement("a");
    a.href=URL.createObjectURL(new Blob([csv],{type:"text/csv;charset=utf-8"}));
    a.download="solicitudes_"+hoyISO()+".csv";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };

  return(
    <div>
      {/* Filtro de período + exportar */}
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",marginBottom:12}}>
        <div style={{display:"flex",gap:4,flexWrap:"wrap"}}>
          {PERIODOS.map(p=>(
            <button key={p.id} onClick={()=>setPer(p.id)} style={{padding:"5px 12px",borderRadius:99,fontSize:12,cursor:"pointer",border:"1px solid "+(per===p.id?"#6366f1":"#E4E7EC"),background:per===p.id?"#6366f1":"#fff",color:per===p.id?"#fff":"#475467",fontWeight:per===p.id?600:400}}>{p.label}</button>
          ))}
        </div>
        <button style={BS(true)} onClick={exportCSV} disabled={!rq.length}>⬇ Exportar Excel (CSV)</button>
      </div>

      {/* KPIs resumen */}
      <Grid cols={4} mob={mob}>
        <Kpi value={rq.length} label={per==="todo"?"Total solicitudes":"Solicitudes ingresadas"} color="#6366f1" mob={mob}/>
        <Kpi value={abiertas.length} label="Siguen abiertas" color="#3b82f6" mob={mob}/>
        <Kpi value={cerradas.length+" ("+pctCierre+"%)"} label="Cerradas" color="#10b981" mob={mob}/>
        <Kpi value={fmtDias(avgGlobal)} label="Prom. resolución" color="#f97316" mob={mob}/>
      </Grid>

      {/* ¿Se cumple el objetivo? */}
      <div style={{fontSize:12,fontWeight:700,color:"#475467",textTransform:"uppercase",letterSpacing:.4,margin:"4px 0 8px"}}>¿Se está cumpliendo el objetivo?</div>
      <Grid cols={mob?1:2} mob={mob}>
        <Kpi value={pctLegal===null?"---":pctLegal+"%"} label={"Respondidas dentro de 20 días · Ley 21.442 art. 18"+(conResp.length?" ("+nRespOk+" de "+conResp.length+")":"")} color={pctLegal===null?"#667085":pctLegal>=95?"#10b981":pctLegal>=80?"#f59e0b":"#ef4444"} mob={mob}/>
        <Kpi value={legalVenc} label="Sin respuesta y con plazo legal vencido" color={legalVenc?"#ef4444":"#10b981"} mob={mob}/>
      </Grid>
      <Grid cols={4} mob={mob}>
        <Kpi value={pctPlazo===null?"---":pctPlazo+"%"} label={"Resueltas dentro de plazo"+(conPlazo.length?" ("+nEnPlazo+" de "+conPlazo.length+")":"")} color={pctPlazo===null?"#667085":pctPlazo>=80?"#10b981":pctPlazo>=50?"#f59e0b":"#ef4444"} mob={mob}/>
        <Kpi value={abFuera.length} label="Abiertas fuera de plazo" color={abFuera.length?"#f97316":"#10b981"} mob={mob}/>
        <Kpi value={fmtHoras(hAsig)} label={"Tiempo hasta asignar"+(nAsig?" ("+nAsig+" asignadas)":"")} color="#6366f1" mob={mob}/>
        <Kpi value={pctSi===null?"---":pctSi+"%"} label={"Residente confirma solución"+(evaluadas.length?" ("+nSi+" de "+evaluadas.length+" respuestas)":" (sin respuestas)")} color={pctSi===null?"#667085":pctSi>=80?"#10b981":pctSi>=50?"#f59e0b":"#ef4444"} mob={mob}/>
      </Grid>

      {rq.length===0&&<div style={card}><Empty msg="No hay solicitudes en este período"/></div>}

      {/* Sin asignar */}
      {sinAsignar.length>0&&(
        <div style={{...card,background:"#fffbeb",border:"1px solid #fde68a",marginBottom:12}}>
          <div style={{fontWeight:700,color:"#92400e",fontSize:13,marginBottom:8}}>⚠ {sinAsignar.length} solicitud{sinAsignar.length>1?"es":""} sin asignar</div>
          {sinAsignar.slice(0,5).map(r=>(
            <div key={r.id} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,padding:"5px 0",borderBottom:"1px solid #fde68a",fontSize:12}}>
              <span style={{fontWeight:600,color:"#3b82f6"}}>{r.code}</span>
              <span style={{color:"#475467",flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{r.category} · hace {diasAbierta(r)} día(s)</span>
              <PBadge p={r.priority}/>
            </div>
          ))}
          {sinAsignar.length>5&&<div style={{fontSize:11,color:"#92400e",marginTop:4}}>...y {sinAsignar.length-5} más</div>}
        </div>
      )}

      {/* Tendencia mensual */}
      <div style={{...card,marginBottom:12}}>
        <div style={{fontWeight:700,fontSize:13,marginBottom:12}}>📈 Tendencia mensual (últimos 6 meses)</div>
        <div style={{display:"flex",gap:4,alignItems:"flex-end",height:118}}>
          {tendencia.map(m=>(
            <div key={m.label} style={{flex:1,display:"flex",flexDirection:"column",alignItems:"center",gap:2}}>
              <div style={{width:"100%",display:"flex",gap:2,alignItems:"flex-end",height:80}}>
                <div title={"Creadas: "+m.creadas} style={{flex:1,background:"#3b82f6",borderRadius:"3px 3px 0 0",height:m.creadas?Math.max(3,Math.round(m.creadas/maxTend*80)):1}}/>
                <div title={"Cerradas: "+m.cerradas} style={{flex:1,background:"#10b981",borderRadius:"3px 3px 0 0",height:m.cerradas?Math.max(3,Math.round(m.cerradas/maxTend*80)):1}}/>
              </div>
              <div style={{fontSize:12,color:"#475467",fontWeight:600}}>{m.creadas} / {m.cerradas}</div>
              <div style={{fontSize:12,color:"#667085"}}>{m.label}</div>
            </div>
          ))}
        </div>
        <div style={{display:"flex",gap:12,marginTop:6,justifyContent:"center"}}>
          <div style={{display:"flex",gap:4,alignItems:"center"}}><div style={{width:10,height:10,background:"#3b82f6",borderRadius:2}}/><span style={{fontSize:11,color:"#475467"}}>Creadas</span></div>
          <div style={{display:"flex",gap:4,alignItems:"center"}}><div style={{width:10,height:10,background:"#10b981",borderRadius:2}}/><span style={{fontSize:11,color:"#475467"}}>Cerradas</span></div>
        </div>
      </div>

      <div style={{display:"grid",gridTemplateColumns:mob?"1fr":"1fr 1fr",gap:12}}>
        {/* Por categoría */}
        <div style={card}>
          <div style={{fontWeight:700,fontSize:13,marginBottom:10}}>📂 Por categoría</div>
          {catStats.length===0?<Empty msg="Sin datos"/>:catStats.map(x=>(
            <div key={x.c} style={{marginBottom:10}}>
              <div style={{display:"flex",justifyContent:"space-between",gap:6,fontSize:11,marginBottom:3}}>
                <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",minWidth:0,fontWeight:500}}>{x.c}</span>
                <div style={{display:"flex",gap:4,flexShrink:0,alignItems:"center"}}>
                  <span style={{fontWeight:700}}>{x.total}</span>
                  {x.avg!==null&&<span style={bdg("#475467","#F2F4F7")}>{fmtDias(x.avg)} prom.</span>}
                  {x.abiertas>0&&<span style={bdg("#d97706","#fffbeb")}>{x.abiertas} abierta{x.abiertas>1?"s":""}</span>}
                </div>
              </div>
              <div style={{height:6,background:"#F2F4F7",borderRadius:99}}>
                <div style={{height:6,background:"#6366f1",borderRadius:99,width:(x.total/maxCat*100)+"%"}}/>
              </div>
            </div>
          ))}
        </div>

        {/* Responsables */}
        <div style={card}>
          <div style={{fontWeight:700,fontSize:13,marginBottom:10}}>👤 Desempeño por responsable</div>
          {respArr.length===0?<Empty msg="Sin datos"/>:respArr.map(([resp,st])=>{
            const pct=st.asignadas>0?Math.round(st.cerradas/st.asignadas*100):0;
            const avg=promDias(st.lista);
            return(
              <div key={resp} style={{marginBottom:12}}>
                <div style={{display:"flex",justifyContent:"space-between",gap:6,fontSize:11,marginBottom:3}}>
                  <span style={{fontWeight:600,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap",minWidth:0}}>{resp}</span>
                  <div style={{display:"flex",gap:4,flexShrink:0}}>
                    <span style={bdg("#10b981","#f0fdf4")}>{st.cerradas}/{st.asignadas}</span>
                    {avg!==null&&<span style={bdg("#475467","#F2F4F7")}>{fmtDias(avg)} prom.</span>}
                    {st.ordVenc>0&&<span style={bdg("#ef4444","#fef2f2")}>{st.ordVenc} orden{st.ordVenc>1?"es":""} venc.</span>}
                  </div>
                </div>
                <div style={{height:6,background:"#F2F4F7",borderRadius:99}}>
                  <div style={{height:6,background:pct>=80?"#10b981":pct>=50?"#f59e0b":"#ef4444",borderRadius:99,width:pct+"%"}}/>
                </div>
                <div style={{fontSize:12,color:"#667085",marginTop:2}}>{st.asignadas>0?pct+"% cerradas · "+st.pendientes+" pendiente"+(st.pendientes!==1?"s":""):"Solo órdenes de trabajo"}</div>
              </div>
            );
          })}
        </div>

        {/* Por estado */}
        <div style={card}>
          <div style={{fontWeight:700,fontSize:13,marginBottom:8}}>📊 Por estado</div>
          {STATUSES.map(s=>{
            const c=rq.filter(r=>r.status===s).length;
            const pct=rq.length?Math.round(c/rq.length*100):0;
            return c>0?(
              <div key={s} style={{display:"flex",alignItems:"center",gap:8,marginBottom:8}}>
                <div style={{width:92,flexShrink:0}}><SBadge s={s}/></div>
                <div style={{flex:1,height:5,background:"#F2F4F7",borderRadius:99}}>
                  <div style={{height:5,background:SC[s]||"#667085",borderRadius:99,width:pct+"%"}}/>
                </div>
                <span style={{fontWeight:700,fontSize:12,minWidth:24,textAlign:"right"}}>{c}</span>
              </div>
            ):null;
          })}
        </div>

        {/* Por prioridad */}
        <div style={card}>
          <div style={{fontWeight:700,fontSize:13,marginBottom:8}}>🚨 Por prioridad</div>
          {PRIORITIES.map(p=>{
            const n=rq.filter(r=>r.priority===p).length;
            const pct=rq.length?Math.round(n/rq.length*100):0;
            return(
              <div key={p} style={{display:"flex",alignItems:"center",gap:8,marginBottom:8}}>
                <div style={{width:92,flexShrink:0}}><PBadge p={p}/></div>
                <div style={{flex:1,height:5,background:"#F2F4F7",borderRadius:99}}>
                  <div style={{height:5,background:PC[p],borderRadius:99,width:pct+"%"}}/>
                </div>
                <span style={{fontWeight:700,fontSize:12,minWidth:20,textAlign:"right"}}>{n}</span>
              </div>
            );
          })}
        </div>

        {/* Cumplimiento de plazos por prioridad */}
        <div style={card}>
          <div style={{fontWeight:700,fontSize:13,marginBottom:2}}>⏱ Cumplimiento de plazos</div>
          <div style={{fontSize:11,color:"#667085",marginBottom:10}}>Cerradas dentro del plazo de su prioridad.</div>
          {slaPrio.map(x=>{
            const pc=pct(x.ok,x.total);
            return(
              <div key={x.p} style={{marginBottom:10}}>
                <div style={{display:"flex",justifyContent:"space-between",gap:6,fontSize:11,marginBottom:3,alignItems:"center"}}>
                  <span><PBadge p={x.p}/> <span style={{color:"#667085"}}>plazo {slaTxt(x.p)}</span></span>
                  <span style={{display:"flex",gap:4,alignItems:"center"}}>
                    <span style={{fontWeight:700}}>{pc===null?"sin cierres":pc+"% ("+x.ok+"/"+x.total+")"}</span>
                    {x.fuera>0&&<span style={bdg("#c2410c","#fff7ed")}>{x.fuera} abierta{x.fuera>1?"s":""} atrasada{x.fuera>1?"s":""}</span>}
                  </span>
                </div>
                <div style={{height:6,background:"#F2F4F7",borderRadius:99}}>
                  <div style={{height:6,background:pc===null?"#E4E7EC":pc>=80?"#10b981":pc>=50?"#f59e0b":"#ef4444",borderRadius:99,width:(pc||0)+"%"}}/>
                </div>
              </div>
            );
          })}
        </div>

        {/* Órdenes de trabajo */}
        <div style={card}>
          <div style={{fontWeight:700,fontSize:13,marginBottom:8}}>⚙️ Órdenes de trabajo (hoy)</div>
          <IR l="Total órdenes" v={tasks.length}/>
          <IR l="Completadas / con informe" v={ordComp}/>
          <IR l="Vencidas sin informe" v={ordVenc}/>
          <IR l="Vencen en 3 días" v={ordPorVencer}/>
          <IR l="Pendientes sin fecha límite" v={ordSinFecha}/>
          {stockCrit>0&&(
            <div style={{marginTop:12}}>
              <span style={bdg("#ef4444","#fef2f2")}>⚠ {stockCrit} ítem{stockCrit>1?"s":""} con stock crítico</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── MantView ───────────────────────────────────────────────────────────────
function MantView({mant,setMant,role,showToast,mob,respList,towers,equipos,setEquipos,certs,setCerts}){
  const [sub,setSub]=useState("list");
  const [sel,setSel]=useState(null);
  const [showForm,setShowForm]=useState(false);
  const [editItem,setEdit]=useState(null);
  const [fi,setFi]=useState({cat:"",status:"",q:""});
  const [mantTab,setMantTab]=useState("mant");
  const [showCertForm,setShowCertForm]=useState(false);
  const [editCert,setEditCert]=useState(null);
  const readOnly=!can(role,"mantencion");
  const activeEquipos=(equipos||[]).filter(eq=>eq.active);
  const enriched=mant.map(m=>({...m,computedStatus:getMantStatus(m)}));
  const vencidas=enriched.filter(m=>m.computedStatus==="Vencida").length;
  const porVencer=enriched.filter(m=>m.computedStatus==="Por vencer").length;
  const certsVenc=(certs||[]).filter(c=>{if(!c.vencimiento)return false;return Math.ceil((new Date(c.vencimiento)-new Date())/86400000)<0;}).length;
  const certsPorV=(certs||[]).filter(c=>{if(!c.vencimiento)return false;const d=Math.ceil((new Date(c.vencimiento)-new Date())/86400000);return d>=0&&d<=30;}).length;
  const visible=enriched.filter(m=>{
    if(fi.cat&&m.category!==fi.cat) return false;
    if(fi.status&&m.computedStatus!==fi.status) return false;
    if(fi.q&&!((m.asset||"")+" "+(m.provider||"")).toLowerCase().includes(fi.q.toLowerCase())) return false;
    return true;
  }).sort((a,b)=>{const ord={Vencida:0,"Por vencer":1,"En ejecucion":2,Vigente:3,Completada:4};return(ord[a.computedStatus]??9)-(ord[b.computedStatus]??9);});

  const saveMant=item=>{
    const ts=new Date().toISOString();
    if(editItem){setMant(p=>p.map(m=>m.id===item.id?item:m));showToast("Actualizado");}
    else{const code=genCode(mant,"MAN-");setMant(p=>[normMant({...item,id:code,code,createdAt:ts}),...p]);showToast("Mantención "+code+" creada");}
    setShowForm(false); setEdit(null);
  };
  const saveCert=item=>{
    if(editCert?.id){setCerts(p=>p.map(c=>c.id===item.id?item:c));showToast("Actualizado");}
    else{setCerts(p=>[{...item,id:"cert"+uid()},...p]);showToast("Certificación registrada");}
    setShowCertForm(false); setEditCert(null);
  };

  if(sub==="detail"&&sel){
    const item=normMant(mant.find(m=>m.id===sel.id)||sel);
    return <MantDetail item={item} mant={mant} setMant={setMant} role={role} showToast={showToast} mob={mob} readOnly={readOnly} onBack={()=>{setSub("list");setMantTab("mant");}} respList={respList}/>;
  }

  const mantTabs=[{id:"mant",label:"Mantenciones"},{id:"certs",label:"Certificaciones"+(certsVenc+certsPorV>0?" ⚠":"")}];
  return(
    <div>
      {vencidas>0&&mantTab==="mant"&&<div style={{...card,background:"#fef2f2",border:"1px solid #fca5a5",display:"flex",alignItems:"center",gap:10,marginBottom:12}}><span style={{fontWeight:700,color:"#D92D20"}}>✗</span><strong style={{color:"#D92D20"}}>{vencidas} vencida(s)</strong></div>}
      {porVencer>0&&mantTab==="mant"&&<div style={{...card,background:"#fffbeb",border:"1px solid #fde68a",display:"flex",alignItems:"center",gap:10,marginBottom:12}}><span style={{fontWeight:700,color:"#92400e"}}>!</span><strong style={{color:"#92400e"}}>{porVencer} por vencer</strong></div>}
      {certsVenc>0&&mantTab==="certs"&&<div style={{...card,background:"#fef2f2",border:"1px solid #fca5a5",display:"flex",alignItems:"center",gap:10,marginBottom:12}}><span style={{fontWeight:700,color:"#D92D20"}}>✗</span><strong style={{color:"#D92D20"}}>{certsVenc} certificación(es) vencida(s)</strong></div>}
      {certsPorV>0&&mantTab==="certs"&&<div style={{...card,background:"#fffbeb",border:"1px solid #fde68a",display:"flex",alignItems:"center",gap:10,marginBottom:12}}><span style={{fontWeight:700,color:"#92400e"}}>!</span><strong style={{color:"#92400e"}}>{certsPorV} vencen en 30 días</strong></div>}
      <Tabs tabs={mantTabs} active={mantTab} onChange={setMantTab}/>
      {mantTab==="mant"&&(
        <div>
          <div style={{...card,padding:12,marginBottom:12}}>
            <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
              <input style={{...inp,flex:2,minWidth:120}} placeholder="Buscar..." value={fi.q} onChange={ev=>setFi(p=>({...p,q:ev.target.value}))}/>
              <select style={{...sel,flex:1}} value={fi.cat} onChange={ev=>setFi(p=>({...p,cat:ev.target.value}))}><option value="">Todas</option>{MANT_CATS.map(c=><option key={c}>{c}</option>)}</select>
              <select style={{...sel,flex:1}} value={fi.status} onChange={ev=>setFi(p=>({...p,status:ev.target.value}))}><option value="">Todos</option>{MANT_ESTADOS.map(s=><option key={s}>{s}</option>)}</select>
              {!readOnly&&<button style={BP(true)} onClick={()=>{setEdit(null);setShowForm(true);}}>+ Nueva</button>}
            </div>
          </div>
          {visible.length===0?<Empty msg="Sin mantenciones"/>:(
            <div>{visible.map(m=>{
              const dL=m.nextDate?Math.ceil((new Date(m.nextDate)-new Date())/86400000):null;
              const dC=dL===null?"#374151":dL<0?"#ef4444":dL<=30?"#f59e0b":"#374151";
              return(
                <div key={m.id} style={{...card,borderLeft:"4px solid "+(MANT_SC[m.computedStatus]||"#E4E7EC"),marginBottom:10,padding:14,cursor:"pointer"}} onClick={()=>{setSel(m);setSub("detail");}}>
                  <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
                    <div style={{flex:1,minWidth:0}}>
                      <div style={{fontWeight:700,fontSize:14,marginBottom:3}}>{m.asset}</div>
                      <div style={{fontSize:11,color:"#475467"}}>{m.subcategory} - {m.location}</div>
                    </div>
                    <div style={{display:"flex",flexDirection:"column",gap:6,alignItems:"flex-end"}}>
                      <MBadge m={m}/>
                      {m.nextDate&&<div style={{fontSize:11,color:dC,fontWeight:600}}>{dL!==null&&(dL<0?Math.abs(dL)+" dias vencida":dL+" dias rest.")}</div>}
                    </div>
                  </div>
                  {!readOnly&&(
                    <div style={{display:"flex",gap:6,marginTop:10}} onClick={ev=>ev.stopPropagation()}>
                      <button style={BS(true)} onClick={()=>{setEdit(m);setShowForm(true);}}>Editar</button>
                      <button style={BG(true)} onClick={()=>setMant(p=>p.filter(x=>x.id!==m.id))}>Eliminar</button>
                    </div>
                  )}
                </div>
              );
            })}</div>
          )}
          {showForm&&<MantForm item={editItem} onSave={saveMant} onClose={()=>{setShowForm(false);setEdit(null);}} respList={respList}/>}
        </div>
      )}
      {mantTab==="certs"&&(
        <div>
          {activeEquipos.length===0?<div style={alrt("warning")}>No hay equipos activos. Ve a Config → Equipos.</div>:(
            <div>
              <div style={{...card,padding:12,marginBottom:12,display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                <div style={{fontSize:13,color:"#475467"}}>{activeEquipos.length} equipos activos</div>
                {!readOnly&&<button style={BP(true)} onClick={()=>{setEditCert(null);setShowCertForm(true);}}>+ Nueva certificación</button>}
              </div>
              {activeEquipos.map(eq=>{
                const equipCerts=(certs||[]).filter(c=>c.equipoId===eq.id).sort((a,b)=>new Date(b.vencimiento)-new Date(a.vencimiento));
                const lastCert=equipCerts[0];
                const dL=lastCert?.vencimiento?Math.ceil((new Date(lastCert.vencimiento)-new Date())/86400000):null;
                const cColor=dL===null?"#6b7280":dL<0?"#ef4444":dL<=30?"#f59e0b":"#10b981";
                const cBg=dL===null?"#f9fafb":dL<0?"#fef2f2":dL<=30?"#fffbeb":"#f0fdf4";
                return(
                  <div key={eq.id} style={{...card,marginBottom:10,borderLeft:"4px solid "+cColor}}>
                    <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:8,flexWrap:"wrap"}}>
                      <div style={{flex:1}}>
                        <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:4}}>
                          <span style={{fontSize:22}}>{eq.icono}</span>
                          <div><div style={{fontWeight:700,fontSize:14}}>{eq.nombre}</div><div style={{fontSize:11,color:"#475467"}}>Frecuencia: {eq.frecuencia}</div></div>
                        </div>
                        {lastCert?(
                          <div style={{background:cBg,borderRadius:8,padding:"8px 10px",marginTop:6}}>
                            <div style={{fontSize:12,fontWeight:600,color:cColor}}>{dL<0?"Vencida hace "+Math.abs(dL)+" días":dL===0?"Vence hoy":dL<=30?"Vence en "+dL+" días":"Vigente · "+dL+" días"}</div>
                            <div style={{fontSize:11,color:"#475467",marginTop:2}}>Última: {fmtD(lastCert.fecha)} · Vence: {fmtD(lastCert.vencimiento)}</div>
                            {lastCert.empresa&&<div style={{fontSize:11,color:"#475467"}}>Empresa: {lastCert.empresa}</div>}
                          </div>
                        ):<div style={{...alrt("warning"),margin:"6px 0 0"}}>Sin certificación registrada</div>}
                      </div>
                      {!readOnly&&<button style={BS(true)} onClick={()=>{setEditCert({equipoId:eq.id,equipoNombre:eq.nombre});setShowCertForm(true);}}>+ Registrar</button>}
                    </div>
                    {equipCerts.length>1&&(
                      <details style={{marginTop:8}}>
                        <summary style={{fontSize:11,color:"#6366f1",cursor:"pointer"}}>Historial ({equipCerts.length})</summary>
                        <div>{equipCerts.map(c=><div key={c.id} style={{fontSize:11,padding:"4px 0",borderBottom:"1px solid #F2F4F7",display:"flex",justifyContent:"space-between"}}><span>{fmtD(c.fecha)} → {fmtD(c.vencimiento)}</span><span style={{color:"#475467"}}>{c.empresa}</span></div>)}</div>
                      </details>
                    )}
                  </div>
                );
              })}
              {showCertForm&&<CertForm cert={editCert} equipos={activeEquipos} towers={towers} onSave={saveCert} onClose={()=>{setShowCertForm(false);setEditCert(null);}}/>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function CertForm({cert,equipos,towers,onSave,onClose}){
  const actT=(towers||[]).filter(t=>t.active);
  const [f,setF]=useState({equipoId:cert?.equipoId||equipos[0]?.id||"",equipoNombre:cert?.equipoNombre||equipos[0]?.nombre||"",fecha:hoyISO(),vencimiento:"",empresa:"",torre:"",ubicacion:"",notas:"",...(cert?.id?cert:{})});
  const setFld=(k,v)=>setF(p=>({...p,[k]:v}));
  return(
    <div style={MSt}><div style={{background:"#fff",borderRadius:12,width:"100%",maxWidth:520,padding:"20px",marginTop:16,marginBottom:16}}>
      <div style={{display:"flex",justifyContent:"space-between",marginBottom:14}}><h3 style={{margin:0,fontSize:15}}>Registrar Certificación</h3><button style={BG(true)} onClick={onClose}>✕</button></div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
        <div style={{...fg,gridColumn:"1/-1"}}><label style={lbl}>Equipo *</label><select style={sel} value={f.equipoId} onChange={ev=>{const eq=equipos.find(x=>x.id===ev.target.value);setFld("equipoId",ev.target.value);setFld("equipoNombre",eq?.nombre||"");}}>{equipos.map(eq=><option key={eq.id} value={eq.id}>{eq.icono} {eq.nombre}</option>)}</select></div>
        <div style={fg}><label style={lbl}>Torre</label><select style={sel} value={f.torre} onChange={ev=>setFld("torre",ev.target.value)}><option value="">Sin torre</option>{actT.map(t=><option key={t.id} value={t.name}>{t.label}</option>)}</select></div>
        <div style={fg}><label style={lbl}>Ubicación</label><input style={inp} value={f.ubicacion} onChange={ev=>setFld("ubicacion",ev.target.value)}/></div>
        <div style={fg}><label style={lbl}>Fecha certificación *</label><input type="date" style={inp} value={f.fecha} onChange={ev=>setFld("fecha",ev.target.value)}/></div>
        <div style={fg}><label style={lbl}>Fecha vencimiento *</label><input type="date" style={inp} value={f.vencimiento} onChange={ev=>setFld("vencimiento",ev.target.value)}/></div>
        <div style={{...fg,gridColumn:"1/-1"}}><label style={lbl}>Empresa responsable</label><input style={inp} value={f.empresa} onChange={ev=>setFld("empresa",ev.target.value)}/></div>
        <div style={{...fg,gridColumn:"1/-1"}}><label style={lbl}>Notas</label><textarea style={{...inp,height:60,resize:"vertical"}} value={f.notas} onChange={ev=>setFld("notas",ev.target.value)}/></div>
      </div>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:8}}><button style={BS(true)} onClick={onClose}>Cancelar</button><button style={BP(true)} onClick={()=>{if(!f.equipoId||!f.fecha||!f.vencimiento)return;onSave(f);}}>Guardar</button></div>
    </div></div>
  );
}

function MantForm({item,onSave,onClose,respList}){
  const defCat=MANT_CATS[0];
  const [f,setF]=useState({asset:"",category:defCat,subcategory:MANT_SUBCATS[defCat][0],location:"",tipo:MANT_TIPOS[0],responsible:(respList&&respList[0])||"",provider:"",lastDate:"",nextDate:"",costEstimated:"",costReal:"",description:"",...(item||{})});
  const setFld=(k,v)=>setF(p=>({...p,[k]:v}));
  const subs=MANT_SUBCATS[f.category]||[];
  return(
    <div style={MSt}><div style={{background:"#fff",borderRadius:12,width:"100%",maxWidth:600,padding:"20px",marginTop:16,marginBottom:16}}>
      <div style={{display:"flex",justifyContent:"space-between",marginBottom:16}}><h3 style={{margin:0,fontSize:15}}>{item?"Editar":"Nueva"} mantención</h3><button style={BG(true)} onClick={onClose}>✕</button></div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
        <div style={{...fg,gridColumn:"1/-1"}}><label style={lbl}>Activo *</label><input style={inp} value={f.asset} onChange={ev=>setFld("asset",ev.target.value)} placeholder="ej: Ascensor Torre A"/></div>
        <div style={fg}><label style={lbl}>Categoría</label><select style={sel} value={f.category} onChange={ev=>{const nc=ev.target.value;const ns=MANT_SUBCATS[nc]||[];setFld("category",nc);if(!ns.includes(f.subcategory))setFld("subcategory",ns[0]||"");}}>{MANT_CATS.map(c=><option key={c}>{c}</option>)}</select></div>
        <div style={fg}><label style={lbl}>Subcategoría</label><select style={sel} value={f.subcategory} onChange={ev=>setFld("subcategory",ev.target.value)}>{subs.map(s=><option key={s}>{s}</option>)}</select></div>
        <div style={fg}><label style={lbl}>Ubicación</label><input style={inp} value={f.location} onChange={ev=>setFld("location",ev.target.value)}/></div>
        <div style={fg}><label style={lbl}>Tipo</label><select style={sel} value={f.tipo} onChange={ev=>setFld("tipo",ev.target.value)}>{MANT_TIPOS.map(t=><option key={t}>{t}</option>)}</select></div>
        <div style={fg}><label style={lbl}>Responsable</label><select style={sel} value={f.responsible} onChange={ev=>setFld("responsible",ev.target.value)}>{(respList||[]).map(r=><option key={r}>{r}</option>)}</select></div>
        <div style={fg}><label style={lbl}>Proveedor</label><input style={inp} value={f.provider} onChange={ev=>setFld("provider",ev.target.value)}/></div>
        <div style={fg}><label style={lbl}>Última mantención</label><input type="date" style={inp} value={f.lastDate} onChange={ev=>setFld("lastDate",ev.target.value)}/></div>
        <div style={fg}><label style={lbl}>Próx. vencimiento</label><input type="date" style={inp} value={f.nextDate} onChange={ev=>setFld("nextDate",ev.target.value)}/></div>
        <div style={fg}><label style={lbl}>Costo estimado</label><input type="number" min="0" style={inp} value={f.costEstimated} onChange={ev=>setFld("costEstimated",ev.target.value)}/></div>
        <div style={fg}><label style={lbl}>Costo real</label><input type="number" min="0" style={inp} value={f.costReal} onChange={ev=>setFld("costReal",ev.target.value)}/></div>
        <div style={{...fg,gridColumn:"1/-1"}}><label style={lbl}>Descripción</label><textarea style={{...inp,height:70,resize:"vertical"}} value={f.description} onChange={ev=>setFld("description",ev.target.value)}/></div>
      </div>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:8}}><button style={BS(true)} onClick={onClose}>Cancelar</button><button style={BP(true)} onClick={()=>{if(!f.asset.trim())return;onSave(f);}}>Guardar</button></div>
    </div></div>
  );
}

function MantDetail({item,mant,setMant,role,showToast,mob,readOnly,onBack,respList}){
  const m=normMant(mant.find(x=>x.id===item.id)||item);
  const st=getMantStatus(m);
  const [tab,setTab]=useState("info");
  const [cmt,setCmt]=useState("");
  const [showHF,setShowHF]=useState(false);
  const [showDF,setShowDF]=useState(false);
  const upd=ch=>setMant(p=>p.map(x=>x.id===m.id?{...x,...ch}:x));
  const addCmt=()=>{if(!cmt.trim())return;upd({comments:[...m.comments,{user:role,date:new Date().toISOString(),text:cmt}]});setCmt("");showToast("Comentario agregado");};
  const addHist=h=>{upd({history:[...m.history,{id:"h"+uid(),...h,costReal:+h.costReal}],lastDate:h.date,...(h.marcarVigente?{status:"Vigente"}:{})});showToast("Ejecución registrada");setShowHF(false);};
  const addDoc=d=>{upd({documents:[...m.documents,{id:"doc"+uid(),...d,date:hoyISO()}]});showToast("Documento agregado");setShowDF(false);};
  const dL=m.nextDate?Math.ceil((new Date(m.nextDate)-new Date())/86400000):null;
  const tabs=[{id:"info",label:"Información"},{id:"history",label:"Historial ("+m.history.length+")"},{id:"docs",label:"Documentos ("+m.documents.length+")"},{id:"comments",label:"Comentarios ("+m.comments.length+")"}];
  return(
    <div>
      <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:12,flexWrap:"wrap"}}>
        <button style={BS(true)} onClick={onBack}>← Volver</button>
        <div style={{flex:1}}>
          <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}><span style={{fontWeight:700,fontSize:mob?15:18}}>{m.asset}</span><MBadge m={m}/></div>
          <div style={{fontSize:11,color:"#475467"}}>{m.code} - {m.category}</div>
        </div>
      </div>
      {st==="Vencida"&&<div style={{...card,background:"#fef2f2",border:"1px solid #fca5a5",display:"flex",alignItems:"center",gap:10}}><span style={{fontWeight:700,color:"#D92D20"}}>✗</span><strong style={{color:"#D92D20"}}>VENCIDA hace {Math.abs(dL||0)} días</strong></div>}
      {!readOnly&&(
        <div style={{...card,padding:12,marginBottom:12}}>
          <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
            <select style={{...sel,width:160}} value={m.status} onChange={ev=>upd({status:ev.target.value})}>{MANT_ESTADOS.map(s=><option key={s}>{s}</option>)}</select>
            <button style={BSu(true)} onClick={()=>setShowHF(true)}>+ Registrar ejecución</button>
            <button style={BS(true)} onClick={()=>setShowDF(true)}>+ Documento</button>
          </div>
        </div>
      )}
      <Tabs tabs={tabs} active={tab} onChange={setTab} accent="#6366f1"/>
      {tab==="info"&&(
        <div style={{display:"grid",gridTemplateColumns:mob?"1fr":"1fr 1fr",gap:12}}>
          <div style={card}><IR l="Categoría" v={(m.category||"")+" / "+(m.subcategory||"")}/><IR l="Ubicación" v={m.location}/><IR l="Tipo" v={m.tipo}/><IR l="Responsable" v={m.responsible}/><IR l="Proveedor" v={m.provider}/></div>
          <div style={card}><IR l="Última mantención" v={m.lastDate?fmtD(m.lastDate):"No registrada"}/><IR l="Próximo vencimiento" v={m.nextDate?fmtD(m.nextDate):"No definida"}/><IR l="Días restantes" v={dL===null?"---":dL<0?Math.abs(dL)+" vencida":dL+" días"}/><IR l="Costo estimado" v={m.costEstimated?"$"+Number(m.costEstimated).toLocaleString("es-CL"):"---"}/><IR l="Costo real" v={m.costReal?"$"+Number(m.costReal).toLocaleString("es-CL"):"Pendiente"}/></div>
          <div style={{...card,gridColumn:"1/-1"}}><p style={{fontSize:13,margin:0}}>{m.description||"Sin descripción."}</p></div>
        </div>
      )}
      {tab==="history"&&(
        <div>
          {!readOnly&&!showHF&&<button style={{...BSu(true),marginBottom:12}} onClick={()=>setShowHF(true)}>+ Registrar ejecución</button>}
          {showHF&&<HistForm onSave={addHist} onClose={()=>setShowHF(false)} respList={respList}/>}
          {m.history.length===0&&!showHF?<Empty msg="Sin historial"/>:(
            <div>{[...m.history].sort((a,b)=>new Date(b.date)-new Date(a.date)).map(h=>(
              <div key={h.id||h.date} style={{...card,borderLeft:"4px solid #6366f1",marginBottom:8}}>
                <div style={{fontWeight:600,fontSize:13}}>{h.tipo} - {fmtD(h.date)}</div>
                <div style={{fontSize:11,color:"#475467"}}>{h.responsible}</div>
                {h.notes&&<p style={{fontSize:12,margin:"6px 0 0"}}>{h.notes}</p>}
                {h.costReal>0&&<span style={bdg("#10b981","#f0fdf4")}>${Number(h.costReal).toLocaleString("es-CL")}</span>}
              </div>
            ))}</div>
          )}
        </div>
      )}
      {tab==="docs"&&(
        <div>
          {!readOnly&&!showDF&&<button style={{...BS(true),marginBottom:12}} onClick={()=>setShowDF(true)}>+ Agregar documento</button>}
          {showDF&&<DocForm onSave={addDoc} onClose={()=>setShowDF(false)}/>}
          {m.documents.length===0&&!showDF?<Empty msg="Sin documentos"/>:m.documents.map(d=>(
            <div key={d.id} style={{...card,display:"flex",alignItems:"center",gap:12,marginBottom:8}}>
              <div style={{fontWeight:600,fontSize:13}}>{d.name}</div>
              <div style={{fontSize:11,color:"#475467"}}>{fmtD(d.date)}</div>
            </div>
          ))}
        </div>
      )}
      {tab==="comments"&&(
        <div style={card}>
          {m.comments.map((c,i)=>(
            <div key={i} style={{borderLeft:"3px solid #E4E7EC",paddingLeft:10,marginBottom:10}}>
              <strong style={{fontSize:12}}>{c.user}</strong><span style={{fontSize:12,color:"#667085",marginLeft:8}}>{fmt(c.date)}</span>
              <p style={{margin:"4px 0 0",fontSize:13}}>{c.text}</p>
            </div>
          ))}
          {!readOnly&&(
            <div style={{marginTop:10,display:"flex",gap:8}}>
              <input style={{...inp,flex:1}} placeholder="Comentario..." value={cmt} onChange={ev=>setCmt(ev.target.value)} onKeyDown={ev=>ev.key==="Enter"&&addCmt()}/>
              <button style={BP(true)} onClick={addCmt}>Enviar</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function HistForm({onSave,onClose,respList}){
  const [f,setF]=useState({date:hoyISO(),tipo:MANT_TIPOS[0],responsible:(respList&&respList[0])||"",notes:"",costReal:0,marcarVigente:false});
  return(
    <div style={{...card,border:"2px solid #6366f1",marginBottom:12}}>
      <div style={{display:"flex",justifyContent:"space-between",marginBottom:10}}><div style={{fontWeight:600,fontSize:13}}>Registrar ejecución</div><button style={BG(true)} onClick={onClose}>✕</button></div>
      <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:10}}>
        <div style={fg}><label style={lbl}>Fecha</label><input type="date" style={inp} value={f.date} onChange={ev=>setF(p=>({...p,date:ev.target.value}))}/></div>
        <div style={fg}><label style={lbl}>Tipo</label><select style={sel} value={f.tipo} onChange={ev=>setF(p=>({...p,tipo:ev.target.value}))}>{MANT_TIPOS.map(t=><option key={t}>{t}</option>)}</select></div>
        <div style={fg}><label style={lbl}>Responsable</label><select style={sel} value={f.responsible} onChange={ev=>setF(p=>({...p,responsible:ev.target.value}))}>{(respList||[]).map(r=><option key={r}>{r}</option>)}</select></div>
        <div style={fg}><label style={lbl}>Costo real</label><input type="number" min="0" style={inp} value={f.costReal} onChange={ev=>setF(p=>({...p,costReal:Math.max(0,+ev.target.value)}))}/></div>
        <div style={{...fg,gridColumn:"1/-1"}}><label style={lbl}>Notas</label><textarea style={{...inp,height:60,resize:"vertical"}} value={f.notes} onChange={ev=>setF(p=>({...p,notes:ev.target.value}))}/></div>
        <div style={{...fg,gridColumn:"1/-1",display:"flex",gap:8,alignItems:"center"}}><input type="checkbox" id="mv" checked={f.marcarVigente} onChange={ev=>setF(p=>({...p,marcarVigente:ev.target.checked}))}/><label htmlFor="mv" style={{fontSize:12,cursor:"pointer"}}>Marcar como Vigente</label></div>
      </div>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}><button style={BS(true)} onClick={onClose}>Cancelar</button><button style={BSu(true)} onClick={()=>{if(!f.date)return;onSave(f);}}>Registrar</button></div>
    </div>
  );
}

function DocForm({onSave,onClose}){
  const [f,setF]=useState({name:"",notes:""});
  return(
    <div style={{...card,border:"2px solid #E4E7EC",marginBottom:12}}>
      <div style={{display:"flex",justifyContent:"space-between",marginBottom:10}}><div style={{fontWeight:600,fontSize:13}}>Agregar documento</div><button style={BG(true)} onClick={onClose}>✕</button></div>
      <div style={fg}><label style={lbl}>Nombre *</label><input style={inp} value={f.name} onChange={ev=>setF(p=>({...p,name:ev.target.value}))}/></div>
      <div style={fg}><label style={lbl}>Notas</label><input style={inp} value={f.notes} onChange={ev=>setF(p=>({...p,notes:ev.target.value}))}/></div>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}><button style={BS(true)} onClick={onClose}>Cancelar</button><button style={BP(true)} onClick={()=>{if(!f.name.trim())return;onSave(f);}}>Agregar</button></div>
    </div>
  );
}

// ── ConfigView ─────────────────────────────────────────────────────────────
function ConfigView({cats,setCats,towers,setTowers,equipos,setEquipos,showToast,session,setUsuarios}){
  const [editCat,setEditCat]=useState(null); const [showCF,setShowCF]=useState(false);
  const [editTow,setEditTow]=useState(null); const [showTF,setShowTF]=useState(false);
  const [tab,setTab]=useState("cats");
  const [usuariosLocal,setUsuariosLocal]=useState([]); const [showUF,setShowUF]=useState(false); const [editUser,setEditUser]=useState(null);
  useEffect(()=>{if(tab==="usuarios")loadUsuarios();},[tab]);
  const loadUsuarios=async()=>{
    try{const _uAll=await dbGet("usuarios");const list=Array.isArray(_uAll)?_uAll:[];setUsuariosLocal(list);setUsuarios(list);}catch(ex){console.error(ex);}
  };
  // Crea el usuario completo: cuenta de acceso + ficha con su rol. Devuelve un texto de error o null.
  const saveUsuario=async(u,acc)=>{
    try{
      if(u.isNew){
        let estado;
        try{ estado=await crearCuenta(u.email,(acc&&acc.pass)||claveAzar()); }
        catch(ex){ return errCuenta(ex); }
        const newId="u"+Date.now();
        await setDoc(doc(fbDb,"usuarios",newId),{id:newId,email:u.email,nombre:u.nombre,rol:u.rol,active:true});
        await syncRol({email:u.email,nombre:u.nombre,rol:u.rol,active:true});
        let aviso="";
        if(estado==="existia"||!acc||acc.mail){
          try{ await sendPasswordResetEmail(fbAuth,u.email); aviso=" · se le envió un correo para crear su contraseña"; }
          catch(_){ aviso=" · no se pudo enviar el correo; usa «Enviar acceso»"; }
        }
        showToast("Usuario creado"+(estado==="existia"?" (ese correo ya tenía cuenta)":"")+aviso);
      }
      else{await setDoc(doc(fbDb,"usuarios",String(u.id)),{id:u.id,email:u.email,nombre:u.nombre,rol:u.rol,active:u.active??true},{merge:true});await syncRol({...u,active:u.active??true});showToast("Actualizado");}
      loadUsuarios();setShowUF(false);setEditUser(null);
      return null;
    }catch(ex){ return "No se pudo guardar: "+((ex&&ex.message)||ex); }
  };
  // Para usuarios que no tienen cuenta o que olvidaron la clave: se asegura la cuenta y se envía el correo
  const enviarAcceso=async u=>{
    const email=(u.email||"").trim();
    if(!email.includes("@")){showToast("Este usuario no tiene correo","error");return;}
    try{
      await crearCuenta(email,claveAzar());
      await sendPasswordResetEmail(fbAuth,email);
      showToast("Se envió a "+email+" un correo para crear o cambiar su contraseña");
    }catch(ex){showToast(errCuenta(ex),"error");}
  };
  const toggleUser=async u=>{try{await setDoc(doc(fbDb,"usuarios",String(u.id)),{active:!u.active},{merge:true});await syncRol({...u,active:!u.active});loadUsuarios();}catch(_){showToast("Error","error");}};
  const deleteUser=async u=>{if(!await confirmar("¿Eliminar "+u.nombre+"?"))return;try{await deleteDoc(doc(fbDb,"usuarios",String(u.id)));await quitarRol(u.email);loadUsuarios();showToast("Eliminado");}catch(_){showToast("Error","error");}};
  const toggleCat=id=>setCats(p=>p.map(c=>c.id===id?{...c,active:!c.active}:c));
  const saveCat=cat=>{if(editCat){setCats(p=>p.map(c=>c.id===cat.id?cat:c));}else{setCats(p=>[...p,{...cat,id:"cat"+uid(),order:p.length}]);}showToast("Guardada");setShowCF(false);setEditCat(null);};
  const mvCat=(idx,dir)=>setCats(p=>{const a=[...p];if(dir<0&&idx===0||dir>0&&idx>=p.length-1)return p;[a[idx+dir],a[idx]]=[a[idx],a[idx+dir]];return a.map((c,i)=>({...c,order:i}));});
  const toggleTow=id=>setTowers(p=>p.map(t=>t.id===id?{...t,active:!t.active}:t));
  const saveTow=t=>{if(editTow){setTowers(p=>p.map(x=>x.id===t.id?t:x));}else{setTowers(p=>[...p,{...t,id:"t"+uid()}]);}showToast("Guardada");setShowTF(false);setEditTow(null);};
  const sla=Object.fromEntries(PRIORITIES.map(p=>[p,slaTxt(p)]));
  const cfgTabs=[{id:"cats",label:"Categorías"},{id:"towers",label:"Torres"},{id:"equipos",label:"Equipos"},{id:"usuarios",label:"Usuarios"},{id:"sla",label:"SLA"},{id:"derechos",label:"Datos personales"}];
  return(
    <div>
      <Tabs tabs={cfgTabs} active={tab} onChange={setTab}/>
      {tab==="cats"&&(
        <div>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}><div style={{fontSize:13,color:"#475467"}}>{cats.filter(c=>c.active).length} activas</div><button style={BP(true)} onClick={()=>{setEditCat(null);setShowCF(true);}}>+ Nueva</button></div>
          <div style={card}>{cats.map((cat,idx)=>(
            <div key={cat.id} style={{display:"flex",alignItems:"center",gap:8,padding:"10px 0",borderBottom:"1px solid #F2F4F7",opacity:cat.active?1:.5,flexWrap:"wrap"}}>
              <div style={{display:"flex",flexDirection:"column"}}><button style={{...BG(true),padding:"1px 4px",fontSize:12}} onClick={()=>mvCat(idx,-1)}>▲</button><button style={{...BG(true),padding:"1px 4px",fontSize:12}} onClick={()=>mvCat(idx,1)}>▼</button></div>
              <div style={{flex:1,minWidth:0}}><div style={{fontWeight:600,fontSize:13}}>{cat.name}</div><div style={{fontSize:11,color:"#475467",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{cat.subs.join(", ")}</div></div>
              <div style={{display:"flex",gap:4}}><button style={BS(true)} onClick={()=>{setEditCat(cat);setShowCF(true);}}>Editar</button><button style={cat.active?BW(true):BSu(true)} onClick={()=>toggleCat(cat.id)}>{cat.active?"Desact.":"Activar"}</button><button style={BD(true)} onClick={()=>setCats(p=>p.filter(c=>c.id!==cat.id))}>X</button></div>
            </div>
          ))}</div>
          {showCF&&<CatForm cat={editCat} onSave={saveCat} onClose={()=>{setShowCF(false);setEditCat(null);}}/>}
        </div>
      )}
      {tab==="towers"&&(
        <div>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}><div style={{fontSize:13,color:"#475467"}}>{towers.filter(t=>t.active).length} activas</div><button style={BP(true)} onClick={()=>{setEditTow(null);setShowTF(true);}}>+ Nueva torre</button></div>
          <div style={card}>{towers.map(t=>(
            <div key={t.id} style={{display:"flex",alignItems:"center",gap:8,padding:"10px 0",borderBottom:"1px solid #F2F4F7",opacity:t.active?1:.5,flexWrap:"wrap"}}>
              <div style={{width:34,height:34,borderRadius:8,background:"#eff6ff",border:"1px solid #bfdbfe",display:"flex",alignItems:"center",justifyContent:"center",fontWeight:700,fontSize:14,color:"#3b82f6"}}>{t.name}</div>
              <div style={{flex:1}}><div style={{fontWeight:600,fontSize:13}}>{t.label}</div></div>
              <div style={{display:"flex",gap:4}}><button style={BS(true)} onClick={()=>{setEditTow(t);setShowTF(true);}}>Editar</button><button style={t.active?BW(true):BSu(true)} onClick={()=>toggleTow(t.id)}>{t.active?"Desact.":"Activar"}</button><button style={BD(true)} onClick={()=>setTowers(p=>p.filter(x=>x.id!==t.id))}>X</button></div>
            </div>
          ))}</div>
          {showTF&&<TowerForm tower={editTow} onSave={saveTow} onClose={()=>{setShowTF(false);setEditTow(null);}}/>}
        </div>
      )}
      {tab==="equipos"&&(
        <div>
          <div style={{...alrt("info"),marginBottom:12}}>Activa los equipos que existen en tu edificio.</div>
          <div style={card}>{EQUIP_TIPOS.map(et=>{const eq=(equipos||[]).find(x=>x.id===et.id)||{...et,active:false};return(<div key={et.id} style={{display:"flex",alignItems:"center",gap:12,padding:"10px 0",borderBottom:"1px solid #F2F4F7",opacity:eq.active?1:.5}}><div style={{fontSize:24}}>{et.icono}</div><div style={{flex:1}}><div style={{fontWeight:600,fontSize:13}}>{et.nombre}</div><div style={{fontSize:11,color:"#475467"}}>{et.frecuencia}</div></div><button style={eq.active?BW(true):BSu(true)} onClick={()=>setEquipos(p=>p.map(x=>x.id===et.id?{...x,active:!x.active}:x))}>{eq.active?"Desactivar":"Activar"}</button></div>);})}</div>
          <div style={{fontSize:12,color:"#475467",marginTop:8}}>{(equipos||[]).filter(x=>x.active).length} equipos activos</div>
        </div>
      )}
      {tab==="usuarios"&&(
        <div>
          <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:12}}><div style={{fontSize:13,color:"#475467"}}>{usuariosLocal.filter(u=>u.active).length} activos<div style={{fontSize:11,color:"#667085"}}>Aquí se crea el usuario completo, con su acceso. No hace falta entrar a Firebase.</div></div><button style={BP(true)} onClick={()=>{setEditUser(null);setShowUF(true);}}>+ Nuevo usuario</button></div>
          {showUF&&<UserForm user={editUser} existentes={usuariosLocal} onSave={saveUsuario} onClose={()=>{setShowUF(false);setEditUser(null);}}/>}
          <div>{usuariosLocal.map(u=>(
            <div key={u.id} style={{...card,opacity:u.active?1:.6,marginBottom:8}}>
              <div style={{display:"flex",justifyContent:"space-between",gap:8,flexWrap:"wrap"}}>
                <div style={{flex:1}}><div style={{fontWeight:700,fontSize:13}}>{u.nombre}</div><div style={{fontSize:11,color:"#475467"}}>{u.email}</div><span style={bdg("#6366f1","#eef2ff")}>{u.rol}</span></div>
                <div style={{display:"flex",gap:4,flexWrap:"wrap"}}><button style={BS(true)} onClick={()=>{setEditUser(u);setShowUF(true);}}>Editar</button><button style={BS(true)} title="Envía un correo para crear o cambiar la contraseña" onClick={()=>enviarAcceso(u)}>🔑 Enviar acceso</button><button style={u.active?BW(true):BSu(true)} onClick={()=>toggleUser(u)}>{u.active?"Desactivar":"Activar"}</button><button style={BD(true)} onClick={()=>deleteUser(u)}>Eliminar</button></div>
              </div>
            </div>
          ))}</div>
        </div>
      )}
      {tab==="derechos"&&<DerechosAdmin showToast={showToast}/>}
      {tab==="sla"&&(
        <div style={card}>
          <div style={{fontWeight:600,fontSize:13,marginBottom:2}}>Plazo de resolución por prioridad</div>
          <div style={{fontSize:11,color:"#667085",marginBottom:10}}>Con estos plazos se calcula el cumplimiento en Reportes y la marca “Fuera de plazo”.</div>
          {Object.entries(sla).map(([p,t])=>(
            <div key={p} style={{display:"flex",justifyContent:"space-between",marginBottom:10,alignItems:"center"}}><PBadge p={p}/><span style={{fontWeight:600}}>{t}</span></div>
          ))}
        </div>
      )}
    </div>
  );
}

function UserForm({user,onSave,onClose,existentes}){
  const [f,setF]=useState(user?{...user,isNew:false}:{nombre:"",email:"",rol:"Residente",active:true,isNew:true});
  const [rol,setRol]=useState(user?.rol||"Residente");
  const [pass,setPass]=useState("");
  const [verPass,setVerPass]=useState(true);
  const [mail,setMail]=useState(true);
  const [err,setErr]=useState("");
  const [busy,setBusy]=useState(false);
  const generar=()=>{ const abc="abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"; const a=new Uint32Array(10); crypto.getRandomValues(a); setPass(Array.from(a,n=>abc[n%abc.length]).join("")); setVerPass(true); };
  const guardar=async()=>{
    const nombre=f.nombre.trim(), email=f.email.trim().toLowerCase();
    if(!nombre){setErr("Escribe el nombre.");return;}
    if(!user){
      if(!/^\S+@\S+\.\S+$/.test(email)){setErr("Escribe un correo válido.");return;}
      if((existentes||[]).some(u=>(u.email||"").trim().toLowerCase()===email)){setErr("Ya existe un usuario con ese correo.");return;}
      if(pass&&pass.length<6){setErr("La contraseña debe tener al menos 6 caracteres.");return;}
    }
    setErr(""); setBusy(true);
    const e=await onSave({...f,nombre,email:user?f.email:email,rol},{pass,mail:mail||!pass});
    setBusy(false);
    if(e) setErr(e);
  };
  return(
    <div style={MSt}><div style={{background:"#fff",borderRadius:12,width:"100%",maxWidth:480,padding:"20px",marginTop:16}}>
      <div style={{display:"flex",justifyContent:"space-between",marginBottom:14}}><h3 style={{margin:0,fontSize:15}}>{user?"Editar":"Nuevo"} usuario</h3><button style={BG(true)} onClick={onClose} disabled={busy}>✕</button></div>
      <div style={fg}><label style={lbl}>Nombre *</label><input style={inp} value={f.nombre} onChange={ev=>setF(p=>({...p,nombre:ev.target.value}))}/></div>
      <div style={fg}><label style={lbl}>Correo *</label><input type="email" autoCapitalize="none" style={inp} value={f.email} onChange={ev=>setF(p=>({...p,email:ev.target.value}))} disabled={!!user} placeholder="nombre@correo.com"/>{user&&<div style={{fontSize:11,color:"#667085",marginTop:2}}>El correo no se puede cambiar. Si cambió, crea un usuario nuevo y desactiva este.</div>}</div>
      <div style={fg}><label style={lbl}>Rol</label><select style={sel} value={rol} onChange={ev=>{setRol(ev.target.value);setF(p=>({...p,rol:ev.target.value}));}}>{ROLES.map(r=><option key={r} value={r}>{r}</option>)}</select></div>
      {!user&&(
        <div style={{background:"#F9FAFB",border:"1px solid #E4E7EC",borderRadius:8,padding:12,marginTop:4}}>
          <div style={{fontWeight:600,fontSize:12,marginBottom:6}}>🔑 Acceso a la aplicación</div>
          <label style={lbl}>Contraseña inicial <span style={{fontWeight:400,color:"#667085"}}>(opcional)</span></label>
          <div style={{display:"flex",gap:6}}>
            <input type={verPass?"text":"password"} autoComplete="new-password" style={{...inp,flex:1}} value={pass} onChange={ev=>setPass(ev.target.value)} placeholder="Mínimo 6 caracteres"/>
            <button type="button" style={BS(true)} onClick={generar}>Generar</button>
            {pass&&<button type="button" style={BG(true)} onClick={()=>setVerPass(v=>!v)}>{verPass?"Ocultar":"Ver"}</button>}
          </div>
          <label style={{display:"flex",gap:8,alignItems:"center",fontSize:12,marginTop:10,cursor:pass?"pointer":"default",color:"#344054"}}>
            <input type="checkbox" checked={mail||!pass} disabled={!pass} onChange={ev=>setMail(ev.target.checked)}/>
            Enviarle un correo para que cree su propia contraseña
          </label>
          <div style={{fontSize:11,color:"#667085",marginTop:6}}>{pass?"Entrégale esta contraseña a la persona"+(mail?"; además recibirá el correo para cambiarla.":"."):"Si no escribes una contraseña, la persona la crea desde el correo que le llegará."}</div>
        </div>
      )}
      {err&&<div style={{...alrt("error"),marginTop:10}}>{err}</div>}
      <div style={{display:"flex",gap:8,justifyContent:"flex-end",marginTop:12}}><button style={BS(true)} onClick={onClose} disabled={busy}>Cancelar</button><button style={{...BP(true),opacity:busy?.7:1}} onClick={guardar} disabled={busy}>{busy?"Guardando...":user?"Guardar":"Crear usuario"}</button></div>
    </div></div>
  );
}

function CatForm({cat,onSave,onClose}){
  const [name,setName]=useState(cat?cat.name:"");
  const [subs,setSubs]=useState(cat?cat.subs.join("\n"):"");
  const save=()=>{if(!name.trim())return;const s=subs.split("\n").map(x=>x.trim()).filter(Boolean);if(!s.length)return;onSave({...(cat||{}),name:name.trim(),subs:s,active:cat?cat.active:true});};
  return(
    <div style={MSt}><div style={{background:"#fff",borderRadius:12,width:"100%",maxWidth:480,padding:"20px",marginTop:16}}>
      <div style={{display:"flex",justifyContent:"space-between",marginBottom:14}}><h3 style={{margin:0,fontSize:15}}>{cat?"Editar":"Nueva"} categoría</h3><button style={BG(true)} onClick={onClose}>✕</button></div>
      <div style={fg}><label style={lbl}>Nombre *</label><input style={inp} value={name} onChange={ev=>setName(ev.target.value)}/></div>
      <div style={fg}><label style={lbl}>Subcategorías (una por línea)</label><textarea style={{...inp,height:120,resize:"vertical"}} value={subs} onChange={ev=>setSubs(ev.target.value)}/></div>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}><button style={BS(true)} onClick={onClose}>Cancelar</button><button style={BP(true)} onClick={save}>Guardar</button></div>
    </div></div>
  );
}

function TowerForm({tower,onSave,onClose}){
  const [name,setName]=useState(tower?tower.name:"");
  const [label,setLabel]=useState(tower?tower.label:"");
  return(
    <div style={MSt}><div style={{background:"#fff",borderRadius:12,width:"100%",maxWidth:420,padding:"20px",marginTop:16}}>
      <div style={{display:"flex",justifyContent:"space-between",marginBottom:14}}><h3 style={{margin:0,fontSize:15}}>{tower?"Editar":"Nueva"} torre</h3><button style={BG(true)} onClick={onClose}>✕</button></div>
      <div style={fg}><label style={lbl}>Código *</label><input style={inp} value={name} onChange={ev=>setName(ev.target.value)} placeholder="ej: A"/></div>
      <div style={fg}><label style={lbl}>Nombre *</label><input style={inp} value={label} onChange={ev=>setLabel(ev.target.value)} placeholder="ej: Torre A"/></div>
      <div style={{display:"flex",gap:8,justifyContent:"flex-end"}}><button style={BS(true)} onClick={onClose}>Cancelar</button><button style={BP(true)} onClick={()=>{if(!name.trim()||!label.trim())return;onSave({...(tower||{}),name:name.trim(),label:label.trim(),active:tower?tower.active:true});}}>Guardar</button></div>
    </div></div>
  );
}
