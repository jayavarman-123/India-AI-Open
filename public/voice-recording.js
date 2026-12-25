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
  const Offline = window.OfflineAudioContext ?? window.webkitOfflineAudioContext;
  if (!Offline) return null;
  const canCapture = Boolean(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  let enabled = false;
  let checking;
  function ready() {
    if (checking) return checking;
    checking = fetch('/api/voice', { signal: AbortSignal.timeout(5000) }).then(response => response.json())
      .then(result => (enabled = result.enabled === true), () => (enabled = false))
      .finally(() => { checking = undefined; });
    return checking;
  }
  void ready();
  return {
    canCapture, ready,
    available: () => enabled,
    async start(signal) {
      signal.throwIfAborted();
      const microphone = navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } }).then(stream => {
        if (signal.aborted) {
          stream.getTracks().forEach(track => track.stop());
          signal.throwIfAborted();
        }
        return stream;
      });
      const stream = await Promise.race([microphone, new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }))]);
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
    async transcribe(blob, { uploaded = false } = {}) {
      if (!blob.size) throw new Error('No speech was recorded. Try again.');
      if (blob.size > 4 * 1024 * 1024) throw new Error('Choose a short audio file of up to 4 MB.');
      const decoder = new Offline(1, 1, sampleRate);
      let decoded;
      try { decoded = await decoder.decodeAudioData(await blob.arrayBuffer()); }
      catch { throw new Error('This audio could not be read. Try recording again or choose a WAV or MP3 file.'); }
      if (uploaded && decoded.duration > 10) throw new Error('Choose a recording of 10 seconds or less.');
      const length = Math.min(sampleRate * 10, decoded.length);
      if (length < sampleRate / 5) throw new Error('The recording is too short to transcribe.');
      let mono = decoded.getChannelData(0).subarray(0, length);
      if (decoded.numberOfChannels > 1) {
        const offline = new Offline(1, length, sampleRate);
        const source = offline.createBufferSource();
        source.buffer = decoded;
        source.connect(offline.destination);
        source.start();
        mono = (await offline.startRendering()).getChannelData(0);
      }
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
