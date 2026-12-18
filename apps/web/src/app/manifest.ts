import type { MetadataRoute } from "next";

// Para instalar el panel en el celular como app, con el perrito de Mil Cacharros como ícono.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Mil Cacharros Connect",
    short_name: "Mil Cacharros",
    description: "Ventas, metas, inventario y compras de Mil Cacharros, en vivo desde Effi.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f5f5f6",
    theme_color: "#2b2b2b",
    lang: "es-CO",
    icons: [
      { src: "/mascota/app-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/mascota/app-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/mascota/app-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
