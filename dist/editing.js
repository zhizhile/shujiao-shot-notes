import { decodeAudio, mono, seek, withVideo } from './analyze.js';

const scripts = new Map();
function loadScript(url) {
  if (!scripts.has(url)) {
    scripts.set(url, new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = url;
      const fail = () => {
        clearTimeout(timer);
        script.remove();
        scripts.delete(url);
        reject(new Error('模型加载失败'));
      };
      const timer = setTimeout(fail, 25000);
      script.onload = () => { clearTimeout(timer); resolve(); };
      script.onerror = fail;
      document.head.append(script);
    }));
  }
  return scripts.get(url);
}

function canvasFor(video, maxHeight) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, maxHeight / Math.max(video.videoHeight, video.videoWidth));
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  return canvas;
}

const bboxUnion = (a, b) => ({ x0:Math.min(a.x0,b.x0), y0:Math.min(a.y0,b.y0), x1:Math.max(a.x1,b.x1), y1:Math.max(a.y1,b.y1) });
const boxHeight = b => b.y1 - b.y0;
const letters = text => text.replace(/[^\p{L}\p{N}]/gu, '');

function textColor(ctx, line) {
  const counts = [0,0,0,0,0,0,0,0];
  const symbols = line.words?.flatMap(w=>w.symbols ?? []) ?? [];
  const boxes = symbols.length ? symbols.map(s=>s.bbox) : [line.bbox];
  for (const {x0,y0,x1,y1} of boxes) {
    if (x1 <= x0 || y1 <= y0) continue;
    const pixels = ctx.getImageData(x0,y0,x1-x0,y1-y0).data;
    for (let i=0;i<pixels.length;i+=12) {
      const [r,g,b] = [pixels[i],pixels[i+1],pixels[i+2]];
      const max = Math.max(r,g,b), min = Math.min(r,g,b);
      if (min > 185) counts[0]++;
      else if (max < 46) counts[1]++;
      else if (max - min > 105 && max > 221) {
        const hue = max===r ? (g-b)/(max-min) : max===g ? 2+(b-r)/(max-min) : 4+(r-g)/(max-min);
        counts[2+((Math.round(hue)+6)%6)]++;
      }
    }
  }
  const vivid = Math.max(...counts.slice(2));
  if (vivid >= 5 && vivid > counts[0]*1.1) return counts.indexOf(vivid,2);
  return counts[0] >= 4 && counts[0] > counts[1]*.18 ? 0 : 1;
}

function subtitleBoxes(blocks, ctx) {
  const {width,height} = ctx.canvas;
  const rows = blocks.flatMap(b => b.paragraphs.flatMap(p => p.lines)).filter(line => {
    const {x0,y0,x1,y1} = line.bbox;
    const centered = Math.abs((x0+x1)/2-width/2) < width*.24;
    const text=letters(line.text);
    return centered && text.length >= (/\p{Script=Han}/u.test(text)?2:4) && line.confidence >= 47 &&
      y0 > height*.10 && y1 < height*.97 && x1-x0 >= width*.14 && y1-y0 >= height*.012 && y1-y0 < height*.12;
  }).map(line=>({...line, color:textColor(ctx,line)})).sort((a,b)=>a.bbox.y0-b.bbox.y0);
  const groups=[];
  for (const row of rows) {
    const previous=groups.at(-1);
    const height=boxHeight(row.bbox);
    if (previous && previous.color===row.color && row.bbox.y0-previous.box.y1 < height*.85 &&
        row.bbox.y0-previous.box.y1 > -height*.35 && Math.abs(row.bbox.x0+row.bbox.x1-previous.box.x0-previous.box.x1)<width*.27 &&
        Math.abs(height-previous.height) < height*.4) {
      previous.box=bboxUnion(previous.box,row.bbox);
      previous.text+=row.text;
      previous.lines++;
      previous.confidence=Math.min(previous.confidence,row.confidence);
    } else groups.push({box:row.bbox,text:row.text,color:row.color,height,lines:1,confidence:row.confidence});
  }
  return groups;
}

function outlinedText(source, target) {
  const {width,height}=source.canvas;
  const input=source.getImageData(0,0,width,height).data;
  const mask=target.createImageData(width,height);
  mask.data.fill(255);
  const dark=(x,y)=>{
    const i=(y*width+x)*4;
    return Math.max(input[i],input[i+1],input[i+2])<78;
  };
  for(let y=Math.ceil(height*.47);y<height*.955;y++) for(let x=5;x<width-5;x++) {
    const i=(y*width+x)*4;
    const r=input[i],g=input[i+1],b=input[i+2];
    const high=Math.max(r,g,b),low=Math.min(r,g,b);
    if (!(low>169 || (high>170 && high-low>96 && r+g+b>285))) continue;
    const near=(dark(x-3,y)||dark(x+3,y)||dark(x,y-3)||dark(x,y+3));
    if (near) mask.data[i]=mask.data[i+1]=mask.data[i+2]=0;
  }
  target.putImageData(mask,0,0);
}

function cropSubtitle(canvas, box) {
  const padding = Math.max(4, Math.round(boxHeight(box)*.18));
  const x = Math.max(0,box.x0-padding), y = Math.max(0,box.y0-padding);
  const cropped = document.createElement('canvas');
  cropped.width = Math.min(canvas.width,box.x1+padding)-x;
  cropped.height = Math.min(canvas.height,box.y1+padding)-y;
  cropped.getContext('2d').drawImage(canvas,x,y,cropped.width,cropped.height,0,0,cropped.width,cropped.height);
  return cropped.toDataURL('image/png');
}

function similarText(a,b) {
  if (a===b) return true;
  if (Math.min(a.length,b.length)<5) return false;
  if (a.includes(b)||b.includes(a)) return true;
  if (a.length!==b.length) return false;
  return [...a].filter((char,i)=>char!==b[i]).length<=Math.ceil(a.length*.22);
}

function samples(project) {
  const interval = Math.max(1.35,project.duration/16);
  const times = new Set();
  const add = t => {
    const sample=Math.max(0,Math.min(project.duration-.035,Math.round(t*4)/4));
    if (![...times].some(t=>Math.abs(t-sample)<.23)) times.add(sample);
  };
  add(.55);
  for (const portion of [.23,.43,.65,.85]) add(project.duration*portion);
  for (let t=interval*.7;t<project.duration;t+=interval) add(t);
  const step = Math.ceil(project.shots.length/8);
  for (let i=0;i<project.shots.length;i+=step) {
    const shot = project.shots[i];
    add(shot.start+Math.min(.45,(shot.end-shot.start)/2));
  }
  return [...times];
}

async function subtitleCrops(project) {
  const cdn = 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/';
  await loadScript(`${cdn}tesseract.min.js`);
  let worker;
  let expired = false;
  let timer;
  const candidates = [];
  const extract = async () => {
    worker = await Tesseract.createWorker(['chi_sim','eng'], 1, {
      workerPath:`${cdn}worker.min.js`, gzip:false, cachePath:'shot-notes-ocr-fast',
      langPath:'https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@4.1.0',
    });
    if (expired) { await worker.terminate(); return; }
    await worker.setParameters({ tessedit_pageseg_mode:'11' });
    return withVideo(project.video, async video => {
      const canvas = canvasFor(video, 920);
      const ctx = canvas.getContext('2d',{willReadFrequently:true});
      const mask=canvasFor(video,920);
      const maskCtx=mask.getContext('2d');
      const started=performance.now();
      for (const time of samples(project)) {
        if (expired || performance.now()-started>56000) break;
        await seek(video,time);
        ctx.drawImage(video,0,0,canvas.width,canvas.height);
        const {data} = await worker.recognize(canvas,{}, {blocks:true,text:false});
        const rows=subtitleBoxes(data.blocks ?? [],ctx);
        if (!rows.some(row=>row.box.y0>canvas.height*.47 && Math.abs((row.box.x0+row.box.x1)/2-canvas.width/2)<canvas.width*.10 && row.box.x1-row.box.x0>canvas.width*.34)) {
          outlinedText(ctx,maskCtx);
          const isolated=await worker.recognize(mask,{}, {blocks:true,text:false});
          rows.push(...subtitleBoxes(isolated.data.blocks ?? [],ctx));
        }
        for (const row of rows) {
          const y = row.box.y1 / canvas.height;
          const height = row.height / canvas.height;
          const text = letters(row.text);
          const width=(row.box.x1-row.box.x0)/canvas.width;
          const centered=1-Math.abs((row.box.x0+row.box.x1)/canvas.width-1);
          if (width<.25 && centered<.92) continue;
          const excessHeight=Math.max(0,boxHeight(row.box)/canvas.height-.058*row.lines);
          const score = row.confidence + Math.min(32,text.length)*2 + width*24 + centered*14 - excessHeight*1400;
          candidates.push({time,y,height,width,cropHeight:boxHeight(row.box),color:row.color,score,image:cropSubtitle(canvas,row.box),text:row.text.trim(),normal:text});
        }
      }
    });
  };
  try {
    await Promise.race([extract(),new Promise((resolve,reject)=>{
      timer=setTimeout(()=>{
        expired=true;
        if (candidates.length) resolve();
        else reject(new Error('字幕提取超时'));
      },85000);
    })]);
  } finally {
    clearTimeout(timer);
    if (worker) await worker.terminate();
  }
  const styles=[];
  for (const crop of candidates.sort((a,b)=>b.score-a.score)) {
    const known=styles.some(s=>{
      if (Math.abs(s.y-crop.y)>=.075) return false;
      const sameWords=similarText(s.normal,crop.normal);
      const sameSize=Math.abs(s.height-crop.height)<Math.max(.011,crop.height*.30);
      const looseDuplicate=sameWords && crop.cropHeight>s.cropHeight*1.5 && Math.abs(s.width-crop.width)<.08;
      return looseDuplicate || (s.color===crop.color && (sameSize || sameWords));
    });
    if (!known) styles.push(crop);
  }
  return styles.sort((a,b)=>a.time-b.time).map(({time,image,text})=>({time,image,text}));
}

async function flashFrames(project) {
  return withVideo(project.video, async video => {
    const probe = document.createElement('canvas');
    probe.width=24; probe.height=24;
    const ctx=probe.getContext('2d',{willReadFrequently:true});
    const frame=canvasFor(video,520), full=frame.getContext('2d');
    const effects=[];
    let before=0, peak=null;
    for (let t=0;t<project.duration-.02;t+=.125) {
      await seek(video,t);
      ctx.drawImage(video,0,0,24,24);
      const pixels=ctx.getImageData(0,0,24,24).data;
      let white=0,black=0;
      for (let i=0;i<pixels.length;i+=4) {
        if (Math.min(pixels[i],pixels[i+1],pixels[i+2])>230) white++;
        if (Math.max(pixels[i],pixels[i+1],pixels[i+2])<18) black++;
      }
      const signal=white>490 ? 1 : black>535 ? -1 : 0;
      if (signal && !peak && t>.1 && !before) {
        full.drawImage(video,0,0,frame.width,frame.height);
        peak={time:t,type:signal===1?'闪白':'闪黑',image:frame.toDataURL('image/jpeg',.85)};
      }
      if (!signal && peak) {
        if (t-peak.time<=.375) effects.push(peak);
        peak=null;
      }
      before=signal;
    }
    return effects;
  });
}

async function voiceRanges(pcm, rate) {
  const ort = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
  const vad = 'https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.31/dist/';
  await loadScript(`${ort}ort.wasm.min.js`);
  await loadScript(`${vad}bundle.min.js`);
  const detector = await window.vad.NonRealTimeVAD.new({
    modelURL:`${vad}silero_vad_legacy.onnx`, positiveSpeechThreshold:.53, negativeSpeechThreshold:.37,
    minSpeechMs:250, redemptionMs:288, preSpeechPadMs:96,
    ortConfig:runtime=>{runtime.env.wasm.wasmPaths=ort; runtime.env.wasm.numThreads=1;},
  });
  const ranges=[];
  for await (const {start,end} of detector.run(pcm,rate)) ranges.push({start:Math.max(0,start/1000-.18),end:end/1000+.38});
  return ranges;
}

function wavSlice(audio, start, length) {
  const rate=audio.sampleRate;
  const channels=Array.from({length:Math.min(2,audio.numberOfChannels)},(_,i)=>audio.getChannelData(i));
  const first=Math.round(start*rate), frames=Math.min(audio.length-first,Math.round(length*rate));
  const bytes=frames*channels.length*2;
  const buffer=new ArrayBuffer(44+bytes), out=new DataView(buffer);
  const label=(offset,text)=>[...text].forEach((char,i)=>out.setUint8(offset+i,char.charCodeAt(0)));
  label(0,'RIFF'); out.setUint32(4,36+bytes,true); label(8,'WAVE'); label(12,'fmt ');
  out.setUint32(16,16,true); out.setUint16(20,1,true); out.setUint16(22,channels.length,true);
  out.setUint32(24,rate,true); out.setUint32(28,rate*channels.length*2,true);
  out.setUint16(32,channels.length*2,true); out.setUint16(34,16,true);
  label(36,'data'); out.setUint32(40,bytes,true);
  let offset=44;
  for(let i=0;i<frames;i++) for(const channel of channels) {
    out.setInt16(offset, Math.round(Math.max(-1,Math.min(1,channel[first+i]))*32767), true);
    offset+=2;
  }
  return new Blob([buffer],{type:'audio/wav'});
}

async function bgmClip(project) {
  const audio=await decodeAudio(project.video,44100);
  if (!audio) return null;
  const duration=Math.min(audio.duration,project.duration);
  const length=Math.min(10,duration);
  const rate=audio.sampleRate;
  const channels=Array.from({length:audio.numberOfChannels},(_,i)=>audio.getChannelData(i));
  const step=.25;
  const energy=[];
  for(let t=0;t<duration;t+=step) {
    let sum=0,count=0;
    for(let i=Math.floor(t*rate);i<Math.min(audio.length,(t+step)*rate);i+=16) {
      for(const channel of channels) {sum+=channel[i]**2; count++;}
    }
    energy.push(count && Math.sqrt(sum/count));
  }
  if (!energy.some(rms=>rms>.0025)) return null;
  let voices;
  const speechLines=project.shots.flatMap(s=>s.lines ?? []);
  let verified=true;
  let timer;
  try {
    voices=await Promise.race([voiceRanges(mono(audio),rate),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(new Error('人声检测超时')),40000);
    })]);
  } catch {
    verified=false;
    voices=speechLines;
  } finally { clearTimeout(timer); }
  let best=null;
  const starts=Array.from({length:Math.ceil((duration-length)/step)+1},(_,i)=>Math.min(i*step,duration-length));
  for(const start of starts) {
    const end=start+length;
    const overlap=ranges=>Math.min(length,ranges.reduce((total,voice)=>total+Math.max(0,Math.min(end,voice.end)-Math.max(start,voice.start)),0));
    const speech=overlap(voices);
    const window=energy.slice(Math.floor(start/step), Math.ceil(end/step));
    const audible=window.filter(rms=>rms>.0025).length/window.length;
    if (audible<.35) continue;
    const voiceDensity=verified && speech>.12 ? overlap(speechLines)/length : 0;
    const score=speech/length*2+(1-audible)*1.5+(speech>.12?.6:0)+voiceDensity*.35;
    if (!best || score<best.score) best={start,end,speech,score};
  }
  if (!best) return null;
  return {start:best.start,end:best.end,voice:best.speech>.12?'detected':verified?'clear':'unknown',audio:wavSlice(audio,best.start,length)};
}

export async function extractEditing(project, onResult) {
  const tasks = [
    ['subtitles',subtitleCrops], ['bgm',bgmClip], ['effects',flashFrames],
  ];
  await Promise.all(tasks.filter(([name])=>!Object.hasOwn(project.editing ?? {},name)).map(async ([name,extract])=>{
    let value;
    try { value=await extract(project); }
    catch { value={failed:true}; }
    await onResult(name,value);
  }));
}
