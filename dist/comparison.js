export const hookTemplates = {
  '痛点提问': '为什么你做了【具体动作】，却还是【具体结果】？',
  '反常识': '别再【惯常做法】了，真正影响【目标】的是【变量】。',
  '靶子反驳': '有人说【常见观点】，我不同意。我的证据是【案例】。',
  '数字清单': '这【真实数量】个方法，帮你解决【具体问题】。',
  '悬念/秘密': '为什么【现象】会发生？关键在【稍后揭晓的环节】。',
  '故事/经历': '我从【起点】到【结果】，走过一段【具体弯路】。',
  '场景代入': '你有没有遇到过这种时候：你正【动作】，结果【意外】？',
};

function distribution(rows, field) {
  const counts = new Map();
  for (const row of rows) {
    const key = row[field] || '待确认';
    counts.set(key,(counts.get(key) ?? 0)+1);
  }
  return [...counts].map(([label,count])=>({label,count})).sort((a,b)=>b.count-a.count||a.label.localeCompare(b.label,'zh'));
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a,b)=>a-b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[middle] : (sorted[middle-1]+sorted[middle])/2;
}

function visibleQuestions(projects) {
  const seen = new Set();
  return projects.flatMap(project=>(project.note?.comments ?? []).filter(comment=>{
    const question = !comment.author && comment.replyCount===0 && /[?？]|怎么|如何|有没有|能不能/.test(comment.text);
    if (!question || seen.has(comment.text)) return false;
    seen.add(comment.text);
    return true;
  }).map(comment=>({id:project.id,title:project.name,text:comment.text})));
}

function engagement(project) {
  const note=project.note;
  const history=note.metricsHistory ?? [];
  const snapshot=history.at(-1)?.time ?? note.fetchedAt;
  const elapsed=(Date.parse(snapshot)-note.publishedAt)/86400000;
  const {likes,saves}=note.metrics;
  const initial=history[0];
  const days=(Date.parse(snapshot)-Date.parse(initial?.time))/86400000;
  const growth=days>=1&&Number.isInteger(saves)&&Number.isInteger(initial?.metrics.saves)&&saves>initial.metrics.saves?saves-initial.metrics.saves:null;
  return {project,snapshot,age:Number.isFinite(elapsed)&&elapsed>=0?elapsed:null,growth,
    ratio:likes>0&&Number.isInteger(saves)?saves/likes:null};
}

export function compareProjects(projects) {
  const linked = projects.filter(p=>p.note?.id);
  const comparable = linked.length ? linked : projects;
  const unique = [...new Map(comparable.map(p=>[p.note?.id ?? p.asset ?? p.id,p])).values()];
  const analysed = unique.filter(p=>p.spoken);
  const profiles = analysed.map(p=>p.spoken);
  const metrics = unique.filter(p=>p.note?.metrics).map(engagement);
  const ranked = metrics.filter(row=>row.ratio!==null).sort((a,b)=>b.ratio-a.ratio);
  const useful = profiles.filter(p=>p.usefulWindows.length);
  const broll = profiles.map(p=>p.brollEvery).filter(Number.isFinite);
  const groups = new Map();
  for (const p of analysed) {
    if (!p.note?.author || !Number.isFinite(p.note.publishedAt)) continue;
    const key=p.note.authorId || p.note.author;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(p);
  }
  const authors = [...groups.values()].filter(items=>items.length>=2).map(items=>{
    const sorted = items.slice().sort((a,b)=>a.note.publishedAt-b.note.publishedAt);
    const cut=Math.floor(sorted.length/2);
    const summary=rows=>{
      const data=rows.filter(p=>p.note.metrics).map(engagement).filter(row=>row.ratio!==null&&row.age!==null);
      return {hook:distribution(rows.map(p=>p.spoken),'hook'),structure:distribution(rows.map(p=>p.spoken),'structure'),
        ratio:median(data.map(row=>row.ratio)),age:median(data.map(row=>row.age))};
    };
    const intervals=sorted.slice(1).map((p,i)=>(p.note.publishedAt-sorted[i].note.publishedAt)/86400000);
    return {name:sorted[0].note.author,items:sorted,content:distribution(sorted.map(p=>p.spoken),'contentType'),
      covers:distribution(sorted.map(p=>({style:p.spoken.coverStyles.slice().sort().join('＋')})),'style'),
      gap:median(intervals),earlier:summary(sorted.slice(0,cut)),recent:summary(sorted.slice(cut))};
  });
  return {total:unique.length,analysed:analysed.length,metrics,ranked,authors,fallbackReuse:profiles.find(p=>p.reuse?.length)?.reuse[0],
    hooks:distribution(profiles,'hook'),structures:distribution(profiles,'structure'),topics:distribution(profiles,'direction'),
    questions:visibleQuestions(unique),broll:broll.length?{min:Math.min(...broll),max:Math.max(...broll),median:median(broll),count:broll.length}:null,
    duration:median(analysed.map(p=>p.duration)),useful:useful.length?{start:median(useful.map(p=>p.usefulWindows[0].start)),end:median(useful.map(p=>p.usefulWindows.at(-1).end)),count:useful.length}:null};
}
