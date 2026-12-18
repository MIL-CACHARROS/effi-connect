import type { Metadata, Viewport } from "next";
import { Inter, Plus_Jakarta_Sans, Space_Mono } from "next/font/google";
import "./globals.css";

// Letras de Effi ERP: Inter para el texto y Plus Jakarta Sans para títulos y cifras.
const inter = Inter({ variable: "--font-inter", subsets: ["latin"], display: "swap" });
const jakarta = Plus_Jakarta_Sans({ variable: "--font-jakarta", subsets: ["latin"], display: "swap" });
const mono = Space_Mono({ variable: "--font-space-mono", subsets: ["latin"], weight: ["400", "700"], display: "swap" });

export const metadata: Metadata = {
  title: "Mil Cacharros Connect",
  description: "Mil Cacharros: innovación y servicio al alcance de su bolsillo.",
  // En iPhone: "Agregar a pantalla de inicio" abre el panel como app, sin la barra de Safari.
  appleWebApp: { capable: true, title: "Mil Cacharros", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  themeColor: "#2b2b2b",
};

// Pone el tema guardado (o el del sistema) antes de pintar, para que no parpadee de claro a oscuro.
const TEMA = `(function(){try{var t=localStorage.getItem("tema");if(!t)t=matchMedia("(prefers-color-scheme: dark)").matches?"oscuro":"claro";if(t==="oscuro")document.documentElement.classList.add("dark");if(localStorage.getItem("movimiento")==="no")document.documentElement.dataset.quieto="1"}catch(e){}})()`;

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="es" suppressHydrationWarning className={`${inter.variable} ${jakarta.variable} ${mono.variable} h-full antialiased`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: TEMA }} />
      </head>
      <body className="glow-bg min-h-full">{children}</body>
    </html>
  );
}
