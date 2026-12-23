// Ventana de confirmación propia (reemplaza window.confirm, que en celulares y apps instaladas se ve mal o no aparece).
// Uso: if (!(await confirmar("¿Eliminar?"))) return;
export function confirmar(mensaje, { aceptar = "Aceptar", cancelar = "Cancelar", peligro } = {}) {
  const txt = String(mensaje || "");
  const esPeligro = peligro ?? /eliminar|borrar|quitar|rechazar|no se puede deshacer|perder/i.test(txt);
  return new Promise(resolve => {
    const previo = document.activeElement;
    const fondo = document.createElement("div");
    fondo.setAttribute("role", "presentation");
    fondo.style.cssText = "position:fixed;inset:0;background:rgba(16,24,40,.55);display:flex;align-items:center;justify-content:center;padding:16px;z-index:100000;font-family:inherit";
    const caja = document.createElement("div");
    caja.setAttribute("role", "alertdialog"); caja.setAttribute("aria-modal", "true");
    caja.style.cssText = "background:#fff;border-radius:14px;max-width:440px;width:100%;box-shadow:0 20px 40px rgba(16,24,40,.25);padding:20px;box-sizing:border-box";
    const p = document.createElement("div");
    p.style.cssText = "font-size:15px;line-height:1.5;color:#101828;white-space:pre-wrap;max-height:60vh;overflow:auto";
    p.textContent = txt;
    const fila = document.createElement("div");
    fila.style.cssText = "display:flex;gap:8px;justify-content:flex-end;margin-top:18px;flex-wrap:wrap";
    const boton = (t, pri) => { const b = document.createElement("button"); b.type = "button"; b.textContent = t;
      b.style.cssText = "min-height:44px;padding:0 18px;border-radius:10px;font-size:15px;font-weight:600;cursor:pointer;font-family:inherit;" +
        (pri ? "border:none;color:#fff;background:" + (esPeligro ? "#D92D20" : "#1E3A5F") : "border:1px solid #D0D5DD;background:#fff;color:#344054");
      return b; };
    const bNo = boton(cancelar, false), bSi = boton(aceptar, true);
    const fin = v => { document.removeEventListener("keydown", tecla, true); fondo.remove(); try { previo && previo.focus && previo.focus(); } catch (_) { /* sin foco previo */ } resolve(v); };
    const tecla = e => { if (e.key === "Escape") { e.preventDefault(); fin(false); } else if (e.key === "Enter") { e.preventDefault(); fin(true); } };
    bNo.onclick = () => fin(false); bSi.onclick = () => fin(true);
    fondo.onclick = e => { if (e.target === fondo) fin(false); };
    fila.append(bNo, bSi); caja.append(p, fila); fondo.append(caja); document.body.append(fondo);
    document.addEventListener("keydown", tecla, true);
    setTimeout(() => bSi.focus(), 0);
  });
}
