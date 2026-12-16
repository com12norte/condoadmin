// Notificaciones push (Web Push estándar). Módulo compartido: los archivos de api/ que empiezan con "_" no son funciones.
// Las claves VAPID se derivan de la clave privada del proyecto, así no hay que configurar variables nuevas.
import nodeCrypto from "node:crypto";
import webpush from "web-push";

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID;
const FS = () => `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const N = BigInt("0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");

let _claves = null;
export function clavesVapid() {
  if (_claves) return _claves;
  const semilla = nodeCrypto.createHash("sha256").update("vapid|" + String(process.env.FIREBASE_PRIVATE_KEY || "")).digest("hex");
  const d = (BigInt("0x" + semilla) % (N - 1n)) + 1n;
  const priv = Buffer.from(d.toString(16).padStart(64, "0"), "hex");
  const ecdh = nodeCrypto.createECDH("prime256v1"); ecdh.setPrivateKey(priv);
  _claves = { publica: ecdh.getPublicKey().toString("base64url"), privada: priv.toString("base64url") };
  return _claves;
}

const val = v => v && ("stringValue" in v ? v.stringValue : null);
const idDe = endpoint => nodeCrypto.createHash("sha256").update(String(endpoint)).digest("hex").slice(0, 40);

export async function guardarSuscripcion(token, email, rol, sub) {
  if (!sub || typeof sub.endpoint !== "string" || !/^https:\/\//.test(sub.endpoint) || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return false;
  const f = { email: { stringValue: email }, rol: { stringValue: rol }, endpoint: { stringValue: sub.endpoint.slice(0, 900) },
    p256dh: { stringValue: String(sub.keys.p256dh).slice(0, 200) }, auth: { stringValue: String(sub.keys.auth).slice(0, 100) }, creado: { stringValue: new Date().toISOString() } };
  const r = await fetch(`${FS()}/push_subs/${idDe(sub.endpoint)}`, { method: "PATCH", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ fields: f }) });
  return r.ok;
}

// Envía {title, body, url} a todos los dispositivos de los roles indicados. Nunca lanza error.
export async function enviarPush(token, roles, aviso) {
  try {
    const r = await fetch(`${FS()}/push_subs?pageSize=300`, { headers: { Authorization: "Bearer " + token } });
    if (!r.ok) return 0;
    const subs = ((await r.json()).documents || []).map(d => ({ name: d.name, rol: val(d.fields.rol), endpoint: val(d.fields.endpoint), p256dh: val(d.fields.p256dh), auth: val(d.fields.auth) }))
      .filter(s => roles.includes(s.rol) && s.endpoint);
    if (!subs.length) return 0;
    const k = clavesVapid();
    webpush.setVapidDetails("mailto:com12norte@gmail.com", k.publica, k.privada);
    const carga = JSON.stringify({ title: String(aviso.title || "CondoAdmin").slice(0, 80), body: String(aviso.body || "").slice(0, 200), url: aviso.url || "/" });
    let ok = 0;
    await Promise.all(subs.map(async s => {
      try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, carga, { TTL: 86400 }); ok++; }
      catch (e) { if (e && (e.statusCode === 404 || e.statusCode === 410)) await fetch(`https://firestore.googleapis.com/v1/${s.name}`, { method: "DELETE", headers: { Authorization: "Bearer " + token } }).catch(() => {}); }
    }));
    return ok;
  } catch (e) { console.warn("push:", e); return 0; }
}
export const ROLES_ADMIN = ["Administrador", "Administrador Edificio", "Comite"];
