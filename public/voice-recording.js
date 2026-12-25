const sampleRate = 16_000;

function waveFile(samples) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const writer = new DataView(buffer);
  const word = (start, value) => [...value].forEach((letter, index) => writer.setUint8(start + index, letter.charCodeAt(0)));
  word(0, 'RIFF');
  writer.setUint32(4, buffer.byteLength - 8, true);
  word(8, 'WAVEfmt ');
  writer.setUint32(16, 16, true);
  writer.setUint16(20, 1, true);
  writer.setUint16(22, 1, true);
  writer.setUint32(24, sampleRate, true);
  writer.setUint32(28, sampleRate * 2, true);
  writer.setUint16(32, 2, true);
  writer.setUint16(34, 16, true);
  word(36, 'data');
  writer.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => {
    const value = Math.max(-1, Math.min(1, sample));
    writer.setInt16(44 + index * 2, value < 0 ? value * 32768 : value * 32767, true);
  });
  return buffer;
}

export function browserRecording() {
  const Audio = window.AudioContext ?? window.webkitAudioContext;
  const Offline = window.OfflineAudioContext ?? window.webkitOfflineAudioContext;
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !Audio || !Offline) return null;
  let enabled = false;
  void fetch('/api/voice', { signal: AbortSignal.timeout(5000) }).then(response => response.json())
    .then(result => { enabled = result.enabled === true; }).catch(() => {});
  return {
    available: () => enabled,
    async start() {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      const chunks = [];
      let recorder;
      const stopTracks = () => stream.getTracks().forEach(track => track.stop());
      try {
        recorder = new MediaRecorder(stream);
        const audio = new Promise((resolve, reject) => {
          recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
          recorder.onerror = () => { stopTracks(); reject(new Error('The microphone recording stopped.')); };
          recorder.onstop = () => {
            stopTracks();
            resolve(new Blob(chunks, { type: recorder.mimeType }));
          };
        });
        recorder.start();
        return { audio, stop: () => { if (recorder.state !== 'inactive') recorder.stop(); } };
      } catch (error) {
        stopTracks();
        throw error;
      }
    },
    async transcribe(blob) {
      if (!blob.size) throw new Error('No speech was recorded. Try again.');
      const context = new Audio();
      let decoded;
      try { decoded = await context.decodeAudioData(await blob.arrayBuffer()); }
      finally { await context.close(); }
      const length = Math.min(sampleRate * 10, Math.ceil(decoded.duration * sampleRate));
      if (length < sampleRate / 5) throw new Error('Hold the microphone on long enough to ask your question.');
      const offline = new Offline(1, length, sampleRate);
      const source = offline.createBufferSource();
      source.buffer = decoded;
      source.connect(offline.destination);
      source.start();
      const mono = (await offline.startRendering()).getChannelData(0);
      const response = await fetch('/api/voice', {
        method: 'POST', headers: { 'Content-Type': 'audio/wav' },
        body: waveFile(mono), signal: AbortSignal.timeout(15_000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'Voice transcription is unavailable.');
      return result.text;
    },
  };
}
