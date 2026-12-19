// IP del navegador que hace la petición (en Vercel llega en x-real-ip / x-forwarded-for) y comparación con las IP
// autorizadas de un usuario. Las IPv6 se comparan por su red (/64): los equipos de un mismo wifi comparten ese prefijo.

export function ipDe(h: { get(n: string): string | null }) {
  const ip = h.get("x-real-ip") ?? h.get("x-forwarded-for")?.split(",")[0] ?? "";
  return ip.trim().replace(/^::ffff:/i, "");
}

function red6(ip: string) {
  if (!ip.includes(":")) return null;
  const [izq, der = ""] = ip.toLowerCase().split("::");
  const a = izq ? izq.split(":") : [];
  const b = der ? der.split(":") : [];
  const todo = ip.includes("::") ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b] : a;
  return todo.slice(0, 4).map((x) => (parseInt(x || "0", 16) || 0).toString(16)).join(":");
}

export function ipPermitida(ip: string, permitidas: string[]) {
  if (!permitidas.length) return true;
  if (!ip) return false;
  const limpia = ip.replace(/^::ffff:/i, "").toLowerCase();
  return permitidas.some((p) => {
    const q = p.replace(/^::ffff:/i, "").toLowerCase();
    if (q === limpia) return true;
    const r1 = red6(q), r2 = red6(limpia);
    return r1 !== null && r1 === r2;
  });
}
