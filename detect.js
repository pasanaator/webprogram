/* Local, signal-based highlight detection. No media leaves the browser. */
(() => {
  const clamp = x => Math.max(0, Math.min(1, x));
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

  function rms(samples, start = 0, end = samples.length) {
    let energy = 0;
    for (let i = start; i < end; i++) energy += samples[i] ** 2;
    return Math.sqrt(energy / Math.max(1, end - start));
  }

  // Decode short sources to measure even brief sounds. Bound both the compressed
  // input size and the length of the decoded PCM buffer on longer recordings.
  async function decode(file, duration) {
    if (duration > 600 || file.size > 96 * 1024 ** 2) return null;
    const context = new OfflineAudioContext(1, 1, 12000);
    const audio = await context.decodeAudioData(await file.arrayBuffer());
    const levels = new Float32Array(Math.ceil(duration * 5));
    const stride = audio.sampleRate * duration / levels.length;
    for (let ch = 0; ch < audio.numberOfChannels; ch++) {
      const samples = audio.getChannelData(ch);
      for (let i = 0; i < levels.length; i++) {
        const level = rms(samples, Math.floor(i * stride),
          Math.min(samples.length, Math.floor((i + 1) * stride)));
        levels[i] = Math.max(levels[i], level);
      }
    }
    return levels;
  }

  function waitFor(media, event, signal) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(fail, 5000);
      function cleanup() {
        clearTimeout(timeout);
        media.removeEventListener(event, done);
        media.removeEventListener('error', fail);
        signal?.removeEventListener('abort', fail);
      }
      function done() { cleanup(); resolve(); }
      function fail() {
        cleanup();
        reject(signal?.reason || new Error('Could not read the recording. Try another media format.'));
      }
      media.addEventListener(event, done);
      media.addEventListener('error', fail);
      signal?.addEventListener('abort', fail);
    });
  }

  // Compare small RGB thumbnails. Give motion and scene changes a vote even
  // if the soundtrack is quiet. Keep the user's preview and playhead intact.
  async function sample(file, duration, video, needAudio, progress, signal) {
    const media = document.createElement(video ? 'video' : 'audio');
    const url = URL.createObjectURL(file);
    const canvas = document.createElement('canvas');
    canvas.width = 32;
    canvas.height = 18;
    const ctx = video && canvas.getContext('2d', { willReadFrequently: true });
    let context, analyser, levels, previous;
    try {
      media.playsInline = true;
      media.preload = 'auto';
      media.src = url;
      await waitFor(media, 'loadeddata', signal);
      if (video && needAudio && media.captureStream) {
        const probe = media.captureStream();
        needAudio = probe.getAudioTracks().length > 0;
        probe.getTracks().forEach(track => track.stop());
      }
      // Frame seeks can each decode an entire group of pictures. Limit their
      // number when the full audio envelope already provides fine timing.
      const count = Math.min(Math.ceil(duration * 2), needAudio ? 96 : 36);
      const motion = ctx && new Float32Array(count);
      if (needAudio && window.AudioContext) {
        context = new AudioContext();
        const mute = context.createGain();
        mute.gain.value = 0;
        analyser = context.createAnalyser();
        context.createMediaElementSource(media).connect(analyser).connect(mute).connect(context.destination);
        context.resume().catch(() => {});
        levels = new Float32Array(count);
      } else {
        media.muted = true;
      }
      const samples = analyser && new Float32Array(analyser.fftSize);
      for (let i = 0; i < count; i++) {
        signal?.throwIfAborted();
        media.currentTime = (i + 0.5) * duration / count;
        await waitFor(media, 'seeked', signal);
        if (ctx) {
          ctx.drawImage(media, 0, 0, canvas.width, canvas.height);
          const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          if (previous) {
            let change = 0;
            for (let j = 0; j < pixels.length; j++) change += Math.abs(pixels[j] - previous[j]);
            motion[i] = change / (pixels.length * 0.75 * 255);
          }
          previous = pixels;
        }
        if (levels) {
          let watchdog;
          try {
            if (context.state !== 'running') throw new Error('Audio processing unavailable');
            await Promise.race([
              media.play(),
              new Promise((_, reject) => {
                watchdog = setTimeout(() => reject(new Error('Audio playback stalled')), 5000);
              })
            ]);
            await delay(105);
            analyser.getFloatTimeDomainData(samples);
            levels[i] = rms(samples);
          } catch {
            levels = null;
          } finally {
            clearTimeout(watchdog);
            media.pause();
          }
        }
        progress(0.25 + 0.7 * (i + 1) / count);
      }
      return { levels, motion };
    } finally {
      media.pause();
      media.removeAttribute('src');
      media.load();
      URL.revokeObjectURL(url);
      if (context) await context.close();
    }
  }

  // A percentile baseline keeps a single spike from hiding other strong moments.
  function normalize(values, floor) {
    if (!values) return null;
    const sorted = values.slice().sort();
    const high = sorted[sorted.length - 1];
    if (high < floor) return null;
    const base = sorted[Math.floor(values.length * 0.15)];
    const range = Math.max(high * 0.15, sorted[Math.floor(values.length * 0.95)] - base);
    return values.map(x => 0.55 * clamp((x - base) / range) + 0.45 * Math.sqrt(x / high));
  }

  function rank(levels, motion, duration, length, sampled) {
    const audio = normalize(levels, 0.0001);
    const frames = normalize(motion, 0.008);
    const count = audio?.length || frames?.length || levels?.length || motion.length;
    const step = duration / count;
    const events = [];
    let baseline = audio?.[0] || 0;
    for (let i = 0; i < count; i++) {
      const loud = audio?.[i] || 0;
      const change = frames ? frames[Math.floor((i + 0.5) * frames.length / count)] : 0;
      const rise = Math.max(0, loud - baseline);
      const pace = i && audio ? Math.abs(loud - audio[i - 1]) : 0;
      baseline += (loud - baseline) * Math.min(1, step / 2);
      const sound = loud * 0.67 + rise * 0.23 + pace * 0.1;
      const power = audio && frames ? sound * 0.7 + change * 0.3 : sound + change;
      events.push({ loud, rise, pace, change, power });
    }

    // Score windows for a central payoff, sustained activity and quieter cuts.
    const windows = events.map((_, i) => {
      const start = Math.max(0, Math.min(duration - length, (i + 0.5) * step - length / 2));
      const first = Math.max(0, Math.floor(start / step));
      const last = Math.min(count - 1, Math.ceil((start + length) / step) - 1);
      let total = 0, peak = -1, best;
      for (let j = first; j <= last; j++) {
        const event = events[j];
        const position = ((j + 0.5) * step - start) / length;
        const weight = 1 - 0.8 * Math.abs(clamp(position) - 0.53);
        const value = event.power * weight;
        total += event.power;
        if (value > peak) { peak = value; best = event; }
      }
      const boundary = sampled ? 0 : (events[first].loud + events[last].loud) * 0.035;
      return { start, best, rating: peak * 0.64 + total / (last - first + 1) * 0.36 - boundary };
    }).sort((a, b) => b.rating - a.rating);

    const clips = [];
    const top = windows[0].rating;
    for (const { start, best, rating } of windows) {
      if (clips.length === 5 || rating < top * 0.45) break;
      const end = Math.min(duration, start + length);
      if (clips.some(c => start < c.end && end > c.start)) continue;
      let title, reason;
      if (!audio && !frames) {
        title = 'Steady passage';
        reason = 'Little signal variation detected';
      } else if (best.change > best.loud * 1.5 && best.change > 0.3) {
        title = 'Visual shift';
        reason = 'Strong change between frames';
      } else if (best.change > 0.5 && best.loud > 0.5) {
        title = 'High energy';
        reason = 'Sound and movement peak together';
      } else if (best.rise > 0.35) {
        title = 'Energy surge';
        reason = 'A quiet lead-in builds to louder audio';
      } else if (best.pace > 0.25) {
        title = 'Change of pace';
        reason = 'Rapid shifts in volume';
      } else {
        title = 'Audio peak';
        reason = 'Strong audio levels in this section';
      }
      const peaks = Array.from({ length: 90 }, (_, k) => {
        const time = start + (k + 0.5) * length / 90;
        const e = events[Math.min(count - 1, Math.floor(time / step))];
        return audio ? e.loud : e.change;
      });
      const score = top > 0 ? Math.round(99 * (0.65 * rating / top + 0.35 * rating)) : 0;
      clips.push({ start, end, score, title, reason, peaks });
    }
    return clips;
  }

  window.detectHighlights = async (file, mediaElement, targetSeconds, progress = () => {}, signal) => {
    const duration = mediaElement.duration;
    const length = Math.min(duration, Number(targetSeconds));
    if (!Number.isFinite(duration) || !(length > 0)) throw new Error('No usable duration found.');
    signal?.throwIfAborted();
    progress(0.04);
    let levels = await decode(file, duration).catch(() => null);
    const sampled = !levels;
    signal?.throwIfAborted();
    progress(0.25);
    let motion;
    if (mediaElement.videoWidth || sampled) {
      try {
        const data = await sample(file, duration, !!mediaElement.videoWidth, sampled, progress, signal);
        levels ||= data.levels;
        motion = data.motion;
      } catch (error) {
        if (!levels) throw error;
      }
    }
    signal?.throwIfAborted();
    if (!levels && !motion) throw new Error('Audio analysis unavailable. Try a shorter recording.');
    const clips = rank(levels, motion, duration, length, sampled);
    progress(1);
    return clips;
  };
})();
