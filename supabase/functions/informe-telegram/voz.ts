// Nota de voz: frase → audio (Gemini) → MP3, que Telegram muestra como nota de voz.
// A Gemini solo le llega la frase del saludo; las cifras del informe nunca pasan por aquí.
import { Mp3Encoder } from 'npm:@breezystack/lamejs@1.2.7';

const API = 'https://generativelanguage.googleapis.com/v1beta/models';
const VOZ = 'Sulafat'; // cálida
// Cómo se dice la frase. En los modelos 3.8 va aparte del texto (dentro del texto, la leerían en voz alta).
const ESTILO = 'Warm, close and spontaneous, like a real person from Medellín, Colombia sending a quick voice note to a coworker they appreciate. '
  + 'Natural Colombian Spanish accent, relaxed conversational rhythm with varied intonation and a slight smile. Not an announcer, not reading.';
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

export async function hablar(llave: string, frase: string): Promise<{ audio: Blob; segundos: number }> {
  let error = 'sin respuesta';
  for (const modelo of MODELOS) {
    const nuevo = parseFloat(modelo.slice(7)) >= 3.8;
    try {
      const res = await fetch(`${API}/${modelo}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': llave }, signal: AbortSignal.timeout(20_000),
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [nuevo ? { text: frase, speechMetadata: { style: ESTILO } } : { text: `Di en español de Colombia, con voz cálida y natural, como una nota de voz a un compañero: ${frase}` }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: nuevo ? { voice: VOZ } : { prebuiltVoiceConfig: { voiceName: VOZ } } },
          },
        }),
      });
      const j = await res.json().catch(() => null);
      const audio = j?.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData?.data)?.inlineData;
      if (!res.ok || !audio) { error = `${modelo}: ${String(j?.error?.message ?? `HTTP ${res.status}`).slice(0, 120)}`; console.error('voz', error); continue; }
      const { rate, pcm } = muestras(Uint8Array.from(atob(audio.data), (c) => c.charCodeAt(0)), String(audio.mimeType ?? ''));
      if (pcm.length < rate / 2) { error = `${modelo}: audio vacío`; continue; }
      return { audio: mp3(rate, pcm), segundos: Math.round(pcm.length / rate) };
    } catch (e) { error = `${modelo}: ${(e as Error).name}`; console.error('voz', error); }
  }
  throw new Error(`Google no hizo la nota de voz (${error})`);
}
