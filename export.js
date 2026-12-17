(() => {
  'use strict';

  // Chromium writes streaming WebM with an infinite duration. Add the EBML
  // Duration element only for its known header layout (open-ended Segment,
  // 1 ms timestamp scale and no index offsets). Leave other muxers untouched.
  async function finalize(blob, seconds) {
    if (!blob.type.endsWith('/webm')) return blob;
    const header = new Uint8Array(await blob.slice(0, 256).arrayBuffer());
    const matches = (at, bytes) => bytes.every((value, i) => header[at + i] === value);
    if (!matches(0, [0x1a, 0x45, 0xdf, 0xa3]) || header[4] < 0x80) return blob;
    const segment = 5 + (header[4] & 0x7f);
    if (!matches(segment, [0x18, 0x53, 0x80, 0x67, 1, 255, 255, 255, 255, 255, 255, 255])) return blob;
    const info = segment + 12;
    const size = header[info + 4];
    if (!matches(info, [0x15, 0x49, 0xa9, 0x66]) || size < 0x87 || size > 0xf3 ||
        !matches(info + 5, [0x2a, 0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40])) return blob;
    const tracks = info + 5 + (size & 0x7f);
    if (!matches(tracks, [0x16, 0x54, 0xae, 0x6b])) return blob;
    for (let i = info + 5; i < tracks; i++) {
      if (matches(i, [0x44, 0x89])) return blob;
    }
    const duration = new Uint8Array(11);
    duration.set([0x44, 0x89, 0x88]);
    new DataView(duration.buffer).setFloat64(3, seconds * 1000);
    header[info + 4] += duration.length;
    return new Blob([header.subarray(0, tracks), duration, blob.slice(tracks)], { type: blob.type });
  }

  // Record the decoded media directly. This preserves the source dimensions,
  // avoids canvas frame polling and keeps the original audio in sync.
  window.exportClip = async (file, start, end, progress = () => {}, signal) => {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      throw new Error('Choose a valid clip range.');
    }
    const media = document.createElement('video');
    const capture = media.captureStream || media.mozCaptureStream;
    if (!capture || !window.MediaRecorder) {
      throw new Error('Open this page in Chrome or Edge to export clips.');
    }
    signal?.throwIfAborted();
    media.playsInline = true;
    media.muted = true;
    media.preload = 'auto';
    const url = URL.createObjectURL(file);
    let stream, recorder, timer, watchdog;
    const chunks = [];
    let abort;
    try {
      return await new Promise((resolve, reject) => {
        abort = () => reject(new DOMException('Export canceled.', 'AbortError'));
        signal?.addEventListener('abort', abort, { once: true });
        function checkStall() {
          clearTimeout(watchdog);
          watchdog = setTimeout(() => reject(new Error('Export stalled. Keep this tab open and try again.')), 30000);
        }
        checkStall();
        media.onerror = () => reject(new Error('This browser could not decode the recording.'));
        media.onloadeddata = () => {
          end = Math.min(end, media.duration);
          if (!(end > start)) {
            reject(new Error('The clip is outside the recording.'));
            return;
          }
          if (start > 0) {
            media.addEventListener('seeked', record, { once: true });
            media.currentTime = start;
          } else {
            record();
          }
        };
        media.src = url;

        async function record() {
          try {
            signal?.throwIfAborted();
            stream = capture.call(media);
            const video = media.videoWidth > 0;
            const formats = video
              ? ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
              : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
            const mimeType = formats.find(type => MediaRecorder.isTypeSupported(type));
            if (!mimeType || !(video ? stream.getVideoTracks() : stream.getAudioTracks()).length) {
              throw new Error('No supported recording track. Try exporting in Chrome or Edge.');
            }
            const pixels = media.videoWidth * media.videoHeight;
            recorder = new MediaRecorder(stream, {
              mimeType,
              audioBitsPerSecond: 128000,
              videoBitsPerSecond: Math.min(16000000, Math.max(2000000, pixels * 5))
            });
            recorder.ondataavailable = ({ data }) => {
              if (data.size) chunks.push(data);
            };
            recorder.onerror = () => reject(new Error('Could not encode this clip.'));
            recorder.onstop = () => {
              if (!chunks.length) {
                reject(new Error('Export produced an empty clip.'));
                return;
              }
              progress(1);
              resolve(finalize(new Blob(chunks, { type: mimeType.split(';')[0] }), end - start));
            };
            function finish() {
              clearInterval(timer);
              media.pause();
              if (recorder.state === 'recording') recorder.stop();
            }
            media.onended = finish;
            media.ontimeupdate = checkStall;
            progress(0);
            recorder.start(1000);
            await media.play();
            if (recorder.state === 'inactive') return;
            timer = setInterval(() => {
              if (media.currentTime >= end) finish();
              else progress(Math.max(0, (media.currentTime - start) / (end - start)));
            }, 32);
          } catch (error) {
            reject(error);
          }
        }
      });
    } finally {
      signal?.removeEventListener('abort', abort);
      clearTimeout(watchdog);
      clearInterval(timer);
      media.ontimeupdate = media.onended = media.onerror = media.onloadeddata = null;
      if (recorder) {
        recorder.onstop = recorder.ondataavailable = null;
        if (recorder.state !== 'inactive') recorder.stop();
      }
      stream?.getTracks().forEach(track => track.stop());
      media.pause();
      media.removeAttribute('src');
      media.load();
      URL.revokeObjectURL(url);
    }
  };
})();
