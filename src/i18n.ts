import 'dotenv/config';

// Idioma de todo lo que ve una persona o Claude: herramientas, página de autorización, errores y log.
// Sin MCP_LANG se queda en español, como en las versiones anteriores. config.ts rechaza cualquier otro valor.
// Los nombres de parámetros y campos (carpeta, asunto...) no se traducen: son la interfaz de las herramientas.
export const lang: 'es' | 'en' = process.env.MCP_LANG?.trim().toLowerCase() === 'en' ? 'en' : 'es';

export const t = (es: string, en: string): string => (lang === 'en' ? en : es);
