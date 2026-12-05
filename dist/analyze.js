export const sizes = ['远景', '全景', '中景', '近景', '特写', '待确认'];

function videoEvent(video, name) {
  return new Promise((resolve, reject) => {
    const clear = () => {
      clearTimeout(timer);
      video.removeEventListener(name, success);
      video.removeEventListener('error', failure);
    };
    const success = () => { clear(); resolve(); };
    const failure = () => { clear(); reject(new Error('无法读取视频画面，请尝试 H.264 MP4 或 WebM。')); };
    const timer = setTimeout(failure, 12000);
    video.addEventListener(name, success, { once: true });
    video.addEventListener('error', failure, { once: true });
  });
}

export async function seek(video, time) {
  if (Math.abs(video.currentTime - time) < .0001 && video.readyState >= 2) return;
  const ready = videoEvent(video, 'seeked');
  video.currentTime = time;
  await ready;
}

function features(data) {
  const histogram = new Float32Array(64);
  for (let i = 0; i < data.length; i += 4) {
    histogram[(data[i] >> 6) * 16 + (data[i+1] >> 6) * 4 + (data[i+2] >> 6)]++;
  }
  return { data, histogram };
}

function difference(a, b) {
  let pixels = 0, bins = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    pixels += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i+1] - b.data[i+1]) + Math.abs(a.data[i+2] - b.data[i+2]);
  }
  for (let i = 0; i < 64; i++) bins += Math.abs(a.histogram[i] - b.histogram[i]);
  return { pixels: pixels / (a.data.length / 4 * 765), bins: bins / (a.data.length / 2) };
}

let faceDetector;
function loadFaceDetector() {
  const version = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304';
  faceDetector ??= import(`${version}/vision_bundle.mjs`).then(async ({ FilesetResolver, FaceDetector }) => {
    const files = await FilesetResolver.forVisionTasks(`${version}/wasm`);
    return FaceDetector.createFromOptions(files, {
      baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite' },
      runningMode: 'IMAGE', minDetectionConfidence: .65,
    });
  }).catch(() => { faceDetector = null; return null; });
  return faceDetector;
}

function labelFace(detector, frame) {
  const faces = detector?.detect(frame).detections ?? [];
  const ratio = Math.max(0, ...faces.map(face => face.boundingBox.height / frame.height));
  if (!ratio) return '待确认';
  if (ratio >= .53) return '特写';
  if (ratio >= .27) return '近景';
  if (ratio >= .13) return '中景';
  return ratio >= .075 ? '全景' : '远景';
}

export async function withVideo(file, inspect) {
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  video.muted = true;
  video.preload = 'auto';
  video.playsInline = true;
  try {
    const ready = videoEvent(video, 'loadeddata');
    video.src = url;
    await ready;
    return await inspect(video);
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

async function scan(file, report) {
  return withVideo(file, async video => {
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0 || duration > 180) throw new Error('请选择浏览器可读取、时长在 3 分钟以内的短视频。');
    const detector = loadFaceDetector();
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 36;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const capture = () => {
      ctx.drawImage(video, 0, 0, 64, 36);
      return features(ctx.getImageData(0, 0, 64, 36).data);
    };
    const cuts = [0];
    const step = 1 / 6;
    let previous = capture(), previousTime = 0;
    let motion = .02;
    for (let i = 1; i * step < duration; i++) {
      const t = i * step;
      await seek(video, t);
      const current = capture();
      const change = difference(previous, current);
      if (t - cuts.at(-1) >= .30 && duration - t >= .13 &&
          change.pixels >= Math.max(.145, motion * 2.6) && (change.bins >= .16 || change.pixels >= .25)) {
        let left = previousTime, right = t;
        for (let k = 0; k < 4; k++) {
          const middle = (left + right) / 2;
          await seek(video, middle);
          const sample = capture();
          if (difference(previous, sample).pixels < difference(current, sample).pixels) left = middle;
          else right = middle;
        }
        cuts.push(right);
      } else {
        motion = motion * .82 + change.pixels * .18;
      }
      previous = current;
      previousTime = t;
      if (i % 6 === 0) report(5 + 58 * t / duration, '正在检测画面切换…');
    }
    report(65, '正在提取镜头截图…');
    const frame = document.createElement('canvas');
    const scale = 320 / Math.max(video.videoWidth, video.videoHeight);
    frame.width = Math.max(1, Math.round(video.videoWidth * scale));
    frame.height = Math.max(1, Math.round(video.videoHeight * scale));
    const frameCtx = frame.getContext('2d');
    const model = await detector;
    const shots = [];
    for (let i = 0; i < cuts.length; i++) {
      const start = cuts[i];
      const end = cuts[i+1] ?? duration;
      await seek(video, start + Math.min((end-start)*.4, .65));
      frameCtx.drawImage(video, 0, 0, frame.width, frame.height);
      let size = '待确认';
      try { size = labelFace(model, frame); } catch { /* Keep the unconfirmed label. */ }
      shots.push({ start, end, size, image: frame.toDataURL('image/jpeg', .77), title: '', copy: '' });
    }
    return { duration, width: video.videoWidth, height: video.videoHeight, shots };
  });
}

export async function decodeAudio(file, rate) {
  const context = new OfflineAudioContext(1, 1, rate);
  return context.decodeAudioData(await file.arrayBuffer()).catch(() => null);
}

export function mono(audio) {
  const pcm = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const channel = audio.getChannelData(c);
    for (let i = 0; i < pcm.length; i++) pcm[i] += channel[i] / audio.numberOfChannels;
  }
  return pcm;
}

async function transcribe(file, duration, report) {
  const audio = await decodeAudio(file, 16000);
  if (!audio) return [];
  const pcm = mono(audio);
  if (pcm.every(sample => Math.abs(sample) < .003)) return [];
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('speech.js', import.meta.url), { type: 'module' });
    const finish = (fn, value) => { clearTimeout(timer); worker.terminate(); fn(value); };
    const timer = setTimeout(() => finish(reject, new Error('文案识别超时')), 300000);
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') report(78, data.message);
      else if (data.type === 'error') finish(reject, new Error(data.message));
      else finish(resolve, data.chunks.flatMap(item => {
        const [start, end] = item.timestamp;
        return Number.isFinite(start) && start < duration && item.text.trim()
          ? [{ start, end: Math.min(end ?? duration, duration), text: item.text }]
          : [];
      }));
    };
    worker.onerror = () => finish(reject, new Error('文案识别失败'));
    worker.postMessage(pcm, [pcm.buffer]);
  });
}

function opening(transcript, duration) {
  const first = transcript.filter(x => x.start < 6 && x.text.trim());
  if (!first.length) return { start: 0, end: Math.min(5, duration), type: '待确认', text: '', why: '' };
  const ending = first.findIndex((x, i) => x.end - first[0].start >= 1.5 && (
    /[？！?!。]/.test(x.text) || (first[i+1]?.start ?? x.end) - x.end >= .24
  ));
  const lines = ending >= 0 ? first.slice(0, ending + 1) : first;
  const text = lines.map(x => x.text).join('').trim();
  const question = /[？?]|为什么|為什麼|怎么|怎麼|有没有|有沒有|你知道|是不是/.test(text);
  const reversal = /其实|其實|别再|別再|千万别|千萬別|误区|誤區|以为|以為|没想到|沒想到/.test(text);
  const promise = /教你|只需|就能|学会|學會|步搞定|分钟|分鐘/.test(text);
  return {
    start: lines[0].start, end: Math.min(duration, Math.max(lines[0].start + .5, Math.min(9, lines.at(-1).end))), text,
    type: question ? '提问式' : reversal ? '反常识' : promise ? '收益承诺' : '开场候选',
    why: question ? '用问题建立悬念，引导观众继续寻找答案。' : reversal ? '挑战观众原有认知，制造继续看的理由。' : promise ? '先告诉观众看完能获得什么。' : '',
  };
}

function applyTranscript(project, transcript) {
  const groups = project.shots.map(() => []);
  for (const line of transcript) {
    const overlaps = project.shots.map(shot => Math.max(0, Math.min(shot.end, line.end) - Math.max(shot.start, line.start)));
    const best = Math.max(...overlaps);
    if (best > 0) groups[overlaps.indexOf(best)].push(line);
  }
  project.shots.forEach((shot, index) => {
    shot.lines = groups[index];
    shot.copy = shot.lines.map(line => line.text).join('').trim();
    const sentence = shot.copy.split(/(?<=[。！？!?；])\s*/)[0];
    shot.title = /[？?]$/.test(sentence) ? '提出问题' : /^(首先|第一步|接下来|第二步)/.test(sentence) ? '说明步骤' : /^(总结|最后|总之)/.test(sentence) ? '总结' : '';
  });
  project.hook = opening(transcript, project.duration);
  project.warning = '';
}

export async function analyze(file, report) {
  report(3, '正在读取视频…');
  const project = await scan(file, report);
  project.hook = opening([], project.duration);
  try {
    report(73, '正在读取音轨…');
    applyTranscript(project, await transcribe(file, project.duration, report));
  } catch (error) { project.warning = error.message; }
  report(98, '正在保存项目…');
  return project;
}
