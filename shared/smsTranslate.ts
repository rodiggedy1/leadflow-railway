/**
 * English line under Spanish texts (owner-approved 2026-12-21): Command Chat shows the English translation under a
 * text that comes in in Spanish. This quick check decides whether a text is worth asking the AI to translate, so
 * English texts never cost a translation call. It is display-only and changes nothing.
 */

/** The most a text can be for a translation (longer texts are cut to this before translating). */
export const SMS_TRANSLATE_MAX_CHARS = 1000;

// Common Spanish words that are not also everyday English words.
const SPANISH_WORDS = new Set([
  "que", "qué", "puedo", "puede", "pueden", "tengo", "tiene", "tienen", "estoy", "está", "esta", "estamos", "están",
  "mañana", "manana", "hoy", "ayer", "trabajar", "trabajo", "hola", "gracias", "favor", "buenos", "buenas", "dias", "días",
  "señora", "senora", "señor", "senor", "casa", "limpieza", "limpiar", "llegamos", "llegué", "llegue", "llegar", "vamos",
  "voy", "necesito", "quiero", "porque", "pero", "para", "como", "cómo", "cuando", "cuándo", "donde", "dónde", "muy",
  "bien", "hacer", "enfermo", "enferma", "nosotros", "ustedes", "usted", "ella", "él", "los", "las", "del", "una", "uno",
  "con", "sin", "ya", "aquí", "aqui", "allí", "tarde", "noche", "también", "tambien", "nada", "todo", "todos", "mucho",
  "ahora", "después", "despues", "llave", "llaves", "dinero", "pago", "cliente", "clienta", "mande", "información",
  "informacion", "bebe", "bebé", "hijo", "hija", "mi", "mis", "su", "sus", "le", "lo", "nos", "se", "es", "son", "fue",
  "el", "la", "y", "en", "de", "al", "por", "sí", "si", "pues", "entonces", "puerta", "baño", "cocina", "cuarto",
]);
// Words that are Spanish but also common English, or too short to count alone, only count when something else is Spanish.
const WEAK = new Set(["no", "me", "a", "o", "un", "mi", "su", "le", "lo", "se", "es", "el", "la", "y", "en", "de", "al", "si", "con", "una", "uno", "son",
  "sin", "favor", "todo", "nada", "mucho", "pero", "para", "casa", "bebe"]);

/** True when a text looks Spanish enough to show an English translation under it. */
export function looksSpanish(text: string | null | undefined): boolean {
  const value = (text ?? "").trim();
  if (value.length < 4) return false;
  if (/[¿¡]/.test(value)) return true;
  const words = value.toLowerCase().match(/[a-záéíóúüñ]+/g) ?? [];
  let strong = 0;
  let weak = 0;
  const seen = new Set<string>();
  for (const word of words) {
    if (seen.has(word)) continue;
    seen.add(word);
    if (!SPANISH_WORDS.has(word) && !WEAK.has(word)) continue;
    if (WEAK.has(word)) weak += 1;
    else strong += 1;
  }
  const accents = /[ñáéíóú]/.test(value.toLowerCase()) ? 1 : 0;
  // Two real Spanish words, or one plus an accent or two short Spanish words.
  return strong >= 2 || (strong >= 1 && (accents + weak) >= 2) || (strong >= 1 && accents >= 1 && weak >= 1);
}
