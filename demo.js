(() => {
  'use strict';
  // A 120 BPM instrumental with two drops, generated entirely offline.
  window.makeDemo = () => {
    const rate = 22050, length = rate * 45;
    const buffer = new ArrayBuffer(44 + length * 2);
    const header = new DataView(buffer);
    const label = (offset, text) => {
      for (let i = 0; i < text.length; i++) header.setUint8(offset + i, text.charCodeAt(i));
    };
    label(0, 'RIFF');
    header.setUint32(4, buffer.byteLength - 8, true);
    label(8, 'WAVEfmt ');
    header.setUint32(16, 16, true);
    header.setUint16(20, 1, true);
    header.setUint16(22, 1, true);
    header.setUint32(24, rate, true);
    header.setUint32(28, rate * 2, true);
    header.setUint16(32, 2, true);
    header.setUint16(34, 16, true);
    label(36, 'data');
    header.setUint32(40, length * 2, true);

    const tau = Math.PI * 2;
    const roots = [110, 87.307, 130.813, 97.999];
    const melody = [440, 523.25, 659.25, 783.99, 659.25, 880, 783.99, 523.25];
    let seed = 41;
    for (let i = 0; i < length; i++) {
      const t = i / rate, beat = t % .5, step = t % .25;
      const drop = (t >= 12 && t < 20) || (t >= 34 && t < 42);
      const bass = roots[Math.floor(t / 2) % 4];
      const note = melody[Math.floor(t * 4) % 8];
      const phase = tau * note * step;
      const lead = (Math.sin(phase + .5 * Math.sin(2 * phase)) + .3 * Math.sin(phase * 2.003))
        * Math.exp(-10 * step) * Math.min(1, step * 150, (.25 - step) * 100);
      const low = Math.sin(tau * bass * beat) * Math.sin(tau * beat);
      seed = Math.imul(1664525, seed) + 1013904223 | 0;
      const noise = seed / 2147483648;
      const drums = .85 * Math.sin(tau * (50 * beat + 3 * (1 - Math.exp(-35 * beat)))) * Math.exp(-12 * beat)
        + noise * (.19 * Math.exp(-65 * step) + (t % 1 >= .5 ? .45 * Math.exp(-22 * beat) : 0));
      const mix = drop ? drums + .42 * low + .38 * lead : .1 * lead + .05 * low + .035 * drums;
      const gain = Math.min(1, t, (45 - t) / 3);
      header.setInt16(44 + i * 2, 31000 * gain * Math.tanh(mix), true);
    }
    return new File([buffer], 'Neon Pulse.wav', { type: 'audio/wav' });
  };
})();
