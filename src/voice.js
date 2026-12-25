const second = 16_000 * 2;
export const voiceLimit = 44 + 10 * second;

export function isVoiceWave(wave) {
  return Buffer.isBuffer(wave) && wave.length > 44 && wave.length <= voiceLimit && wave.length % 2 === 0 &&
    wave.toString('ascii', 0, 4) === 'RIFF' && wave.readUInt32LE(4) === wave.length - 8 &&
    wave.toString('ascii', 8, 16) === 'WAVEfmt ' && wave.readUInt32LE(16) === 16 &&
    wave.readUInt16LE(20) === 1 && wave.readUInt16LE(22) === 1 && wave.readUInt32LE(24) === 16_000 &&
    wave.readUInt32LE(28) === second && wave.readUInt16LE(32) === 2 && wave.readUInt16LE(34) === 16 &&
    wave.toString('ascii', 36, 40) === 'data' && wave.readUInt32LE(40) === wave.length - 44;
}

export function createVoice({ url, key, model = 'whisper-1', fetcher = fetch } = {}) {
  const endpoint = url && URL.parse(url);
  const loopback = endpoint?.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
  const enabled = Boolean(endpoint && !endpoint.username && !endpoint.password && (endpoint.protocol === 'https:' || loopback));
  let active = 0;
  return {
    enabled,
    async transcribe(wave, signal) {
      if (!enabled) return { status: 503, error: 'Voice transcription is unavailable.' };
      if (!isVoiceWave(wave)) return { status: 400, error: 'Record up to 10 seconds of audio and try again.' };
      if (active >= 2) return { status: 429, error: 'Voice is busy. Try again shortly.' };
      const form = new FormData();
      form.append('file', new Blob([wave], { type: 'audio/wav' }), 'question.wav');
      form.append('model', model);
      form.append('language', 'en');
      form.append('response_format', 'json');
      active++;
      try {
        const response = await fetcher(endpoint, {
          method: 'POST', body: form, redirect: 'error',
          headers: key ? { Authorization: 'Bearer ' + key } : {},
          signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new Error('Voice provider returned an error.');
        }
        const result = await response.json();
        const text = typeof result.text === 'string'
          ? result.text.replace(/\[[^\]]*\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 300) : '';
        return /\p{L}/u.test(text) ? { status: 200, text } : { status: 422, error: 'No speech was detected. Try again.' };
      } catch {
        return { status: 503, error: 'Voice transcription timed out or is unavailable. Try again or type your question.' };
      } finally {
        active--;
      }
    },
  };
}
