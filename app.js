'use strict';
const $ = selector => document.querySelector(selector);
const player = $('video'), input = $('input[type=file]'), drop = $('#drop');
let file, clips, current, job, lengthChoice = 0;

function show(id) {
  for (const section of document.querySelectorAll('main > section')) section.hidden = section.id !== id;
  $('#notice').textContent = '';
}
function busy(title, description) {
  show('working');
  $('#task').textContent = title;
  $('#detail').textContent = description;
  $('progress').value = 0;
  job = new AbortController();
  return job.signal;
}
function reset() {
  player.pause();
  URL.revokeObjectURL(player.src);
  player.removeAttribute('src');
  player.load();

  file = current = clips = null;
  input.value = '';
  show('home');
}
$('#reset').onclick = reset;
$('#cancel').onclick = () => job.abort();
$('#options').onclick = event => {
  if (!event.target.matches('button')) return;
  for (const b of $('#options').children) b.setAttribute('aria-pressed', b === event.target);
  lengthChoice = Number(event.target.dataset.length);
};
drop.onclick = event => {
  if (event.target.closest('#demo')) analyze(window.makeDemo());
  else if (event.target !== input) input.click();
};
input.onchange = () => analyze(input.files[0]);
drop.ondragover = event => { event.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = event => {
  event.preventDefault();
  drop.classList.remove('over');
  analyze(event.dataTransfer.files[0]);
};

async function analyze(source) {
  if (!source) return;
  file = source;
  const signal = busy('Finding highlights…', 'Looking for changes in sound and motion');
  try {
    await new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timeout);
        player.onloadedmetadata = player.onerror = null;
        if (error) reject(error); else resolve();
      };
      const timeout = setTimeout(() => finish(new Error('Could not read the file in time.')), 15000);
      signal.onabort = () => finish(signal.reason);
      player.onerror = () => finish(new Error('Cannot open this file. Try an MP4 or MP3.'));
      player.onloadedmetadata = () => finish();
      player.src = URL.createObjectURL(source);
    });
    const length = lengthChoice || Math.min(30, Math.max(5, Math.round(player.duration / 5)));
    clips = await window.detectHighlights(source, player, length, p => $('progress').value = p, signal);
    if (!clips.length) throw new Error('No highlights found. Try a longer recording.');
    player.hidden = !player.videoWidth;
    $('canvas').hidden = !player.hidden;
    $('#filename').textContent = source.name + ' · ' + clock(player.duration);
    show('results');
    selectClip(0);
  } catch (error) {
    reset();
    if (!signal.aborted) $('#notice').textContent = error.message;
  }
}
function clock(seconds) {
  seconds = Math.floor(seconds + 1e-6);
  return Math.floor(seconds/60) + ':' + String(Math.floor(seconds%60)).padStart(2,'0');
}
function selectClip(i) {
  player.pause();
  current = clips[i];
  current.original ??= {start:current.start, end:current.end, peaks:current.peaks};
  player.currentTime = current.start;
  $('#start').value = +current.start.toFixed(2);
  $('#end').value = +current.end.toFixed(2);
  $('#seek').max = current.end - current.start;
  $('#clips').replaceChildren(...clips.map((clip, index) => {
    const b = document.createElement('button');
    b.className = 'clip';
    b.setAttribute('aria-pressed', index === i);
    b.textContent = (index + 1) + '. ' + clip.title + ' · ' + clock(clip.start) + ' – ' + clock(clip.end);
    const reason = document.createElement('span');
    reason.textContent = clip.reason;
    b.append(reason);
    b.onclick = () => selectClip(index);
    return b;
  }));
  updateTime();
}
for (const field of ['start','end']) {
  $('#' + field).onchange = event => {
    const value = event.target.valueAsNumber;
    const valid = field === 'start' ? value >= 0 && value < current.end : value > current.start && value <= player.duration;
    if (valid) {
      current[field] = value;
      const original = current.original;
      current.peaks = original.peaks.map((_, i) => {
        const t = current.start + i / original.peaks.length * (current.end - current.start);
        return original.peaks[Math.floor((t - original.start) / (original.end - original.start) * original.peaks.length + 1e-6)] || 0;
      });
    }
    $('#notice').textContent = valid ? '' : 'Choose a time inside the recording, with start before end.';
    selectClip(clips.indexOf(current));
  };
}
$('#play').onclick = async () => {
  if (!player.paused) return player.pause();
  if (player.currentTime >= current.end - .04) player.currentTime = current.start;
  try { await player.play(); } catch { $('#notice').textContent = 'Playback failed. Try another file.'; }
};
$('#seek').oninput = event => player.currentTime = current.start + event.target.valueAsNumber;
function updateTime() {
  if (!current) return;
  if (player.currentTime >= current.end) player.pause();
  $('#seek').value = player.currentTime - current.start;
  if (player.hidden) {
    const ctx = $('canvas').getContext('2d');
    ctx.clearRect(0, 0, 960, 420);
    const fraction = $('#seek').value / $('#seek').max;
    current.peaks.forEach((value, i) => {
      const height = 8 + 270 * value;
      ctx.fillStyle = i / current.peaks.length < fraction ? '#d4ff4e' : '#899bff';
      ctx.fillRect(32 + i * 10, 210 - height / 2, 6, height);
    });
  }
  $('#time').textContent = clock(+$('#seek').value) + ' / ' + clock(current.end - current.start);
}
player.ontimeupdate = updateTime;
player.onplay = () => {
  $('#play').textContent = 'Pause';
  function tick() {
    updateTime();
    if (!player.paused) requestAnimationFrame(tick);
  }
  tick();
};
player.onpause = () => $('#play').textContent = 'Play';

$('#export').onclick = async () => {
  player.pause();
  const signal = busy('Exporting clip…', 'Keep this tab active. Export runs in real time.');
  try {
    const blob = await window.exportClip(file, current.start, current.end, p => $('progress').value = p, signal);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    const ext = blob.type.includes('mp4') ? (blob.type.startsWith('audio') ? 'm4a' : 'mp4') : 'webm';
    link.download = file.name.replace(/\.[^.]+$/, '') + '-clip-' + (clips.indexOf(current)+1) + '.' + ext;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    show('results');
  } catch (error) {
    show('results');
    if (!signal.aborted) $('#notice').textContent = error.message;
  }
};
