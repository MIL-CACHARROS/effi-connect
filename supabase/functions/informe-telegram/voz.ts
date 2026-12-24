// Nota de voz: frase → audio (Gemini) → MP3, que Telegram muestra como nota de voz.
// A Gemini solo le llega la frase del saludo; las cifras del informe nunca pasan por aquí.
import { Mp3Encoder } from 'npm:@breezystack/lamejs@1.2.7';

const API = 'https://generativelanguage.googleapis.com/v1beta';
// Voz propia: Google pide poner el acento al crear la voz y dejar en el estilo solo el tono de la frase.
const DISENO = 'An ordinary woman in her early 30s, born and raised in Medellín, Colombia. Not a voice actress. Strong, authentic paisa (Antioquia) accent with its sing-song melody and drawn-out phrase endings. '
  + 'She talks the way people really talk: uneven rhythm, words running together, soft breaths, short natural pauses. Friendly and respectful, neither formal nor exaggerated. Never sounds like an announcer, a call center or someone reading aloud.';
const TONO = 'mid-conversation, talking off the cuff to someone she knows well, natural uneven rhythm, a slight smile in the voice';
// Reserva, si la voz propia no está disponible: una voz de catálogo con el acento pedido en el estilo.
const RESERVA = 'Sulafat';
const ESTILO = 'An ordinary woman from Medellín, Colombia talking off the cuff to someone she knows well. Strong paisa accent with its sing-song melody, uneven natural rhythm, short pauses. '
  + 'Friendly and respectful, neither formal nor exaggerated. Not an announcer, not reading.';
// Se prueba en orden, primero el más expresivo: Google cambia modelos y cupos seguido.
const MODELOS = (Deno.env.get('GEMINI_VOZ_MODELO') ?? 'gemini-3.8-flash-tts,gemini-3.8-flash-lite-tts,gemini-3.1-flash-tts-preview,gemini-2.5-flash-preview-tts')
  .split(',').map((m) => m.trim()).filter(Boolean);

// Los modelos nuevos devuelven un WAV completo; los anteriores, las muestras sueltas (PCM de 16 bits, un canal).
export function muestras(b: Uint8Array, mime: string): { rate: number; pcm: Int16Array } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const cuatro = (i: number) => String.fromCharCode(...b.subarray(i, i + 4));
  let rate = Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24000), ini = 0, fin = b.length;
  if (b.length > 12 && cuatro(0) === 'RIFF') {
    ini = fin;
    for (let i = 12; i + 8 <= b.length;) {
      const largo = v.getUint32(i + 4, true);
      if (cuatro(i) === 'fmt ') rate = v.getUint32(i + 12, true);
      if (cuatro(i) === 'data') { ini = i + 8; fin = Math.min(ini + largo, b.length); break; }
      i += 8 + largo + (largo % 2);
    }
  }
  const pcm = new Int16Array(Math.max(0, fin - ini) >> 1);
  for (let i = 0; i < pcm.length; i++) pcm[i] = v.getInt16(ini + i * 2, true);
  return { rate, pcm };
}

export function mp3(rate: number, pcm: Int16Array): Blob {
  const enc = new Mp3Encoder(1, rate, 64);
  const partes: Uint8Array<ArrayBuffer>[] = [];
  for (let i = 0; i < pcm.length; i += 1152) partes.push(new Uint8Array(enc.encodeBuffer(pcm.subarray(i, i + 1152))));
  partes.push(new Uint8Array(enc.flush()));
  return new Blob(partes, { type: 'audio/mpeg' });
}

// Crea la voz una sola vez; quien llama guarda el id que devuelve.
export async function crearVoz(llave: string): Promise<string> {
  let error = 'sin respuesta';
  for (const language_code of ['es-CO', 'es-US']) { // la documentación no dice si acepta es-CO
    const res = await fetch(`${API}/voices`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': llave }, signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ store: true, voice: { model: 'gemini-3.8-flash-tts', type: 'prompted', display_name: 'Informe paisa conversado', gender: 'female', language_code, prompted: { input: DISENO } } }),
    });
    const j = await res.json().catch(() => null);
    const id = j?.id ?? j?.voice?.id;
    if (res.ok && typeof id === 'string' && id) return id;
    error = String(j?.error?.message ?? `HTTP ${res.status}`).slice(0, 120);
    if (res.status !== 400) break;
  }
  throw new Error(error);
}

export type Hablado = { audio: Blob; segundos: number; propia: boolean; perdida: boolean; error: string };

// propia: salió con la voz creada. perdida: Google ya no la tiene y hay que crearla de nuevo.
export async function hablar(llave: string, frase: string, vozId: string | null): Promise<Hablado> {
  const esNuevo = (m: string) => parseFloat(m.slice(7)) >= 3.8;
  const intentos = [
    ...(vozId ? MODELOS.filter(esNuevo).map((modelo) => ({ modelo, voz: vozId, estilo: TONO })) : []),
    ...MODELOS.map((modelo) => ({ modelo, voz: RESERVA, estilo: ESTILO })),
  ];
  const limite = Date.now() + 70_000;
  let error = 'sin respuesta', perdida = false;
  for (const { modelo, voz, estilo } of intentos) {
    const queda = limite - Date.now();
    if (queda < 3_000) break;
    if (perdida && voz === vozId) continue;
    try {
      const res = await fetch(`${API}/models/${modelo}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': llave }, signal: AbortSignal.timeout(Math.min(20_000, queda)),
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [esNuevo(modelo) ? { text: frase, speechMetadata: { style: estilo } } : { text: `Di con acento paisa de Medellín, Colombia, con voz cálida, relajada y espontánea, como una nota de voz a un amigo: ${frase}` }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: esNuevo(modelo) ? { voice: voz } : { prebuiltVoiceConfig: { voiceName: voz } } },
          },
        }),
      });
      const j = await res.json().catch(() => null);
      const audio = j?.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData?.data)?.inlineData;
      if (!res.ok || !audio) {
        error = `${modelo}: ${String(j?.error?.message ?? `HTTP ${res.status}`).slice(0, 120)}`; console.error('voz', error);
        // Un 404 también puede ser del modelo: solo cuenta si habla de la voz.
        if (voz === vozId && res.status === 404 && /voice/i.test(error)) perdida = true;
        continue;
      }
      const { rate, pcm } = muestras(Uint8Array.from(atob(audio.data), (c) => c.charCodeAt(0)), String(audio.mimeType ?? ''));
      if (pcm.length < rate / 2) { error = `${modelo}: audio vacío`; continue; }
      return { audio: mp3(rate, pcm), segundos: Math.round(pcm.length / rate), propia: voz === vozId, perdida, error };
    } catch (e) { error = `${modelo}: ${(e as Error).name}`; console.error('voz', error); }
  }
  throw new Error(`Google no hizo la nota de voz (${error})`);
}
