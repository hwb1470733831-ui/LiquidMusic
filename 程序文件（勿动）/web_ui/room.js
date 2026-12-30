'use strict';
window.liquidRoom=function({ctx,area,list,el,btn,icon,roomMemory:memory,wall,library}){
  const {state:s,audio,esc,resolveTrackCoverUrl:cover}=ctx;
  const $=id=>document.getElementById(id);
  const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches||window.LM.motion?.effectiveMotionLevel()==='off';
  const count=list.length;
  const mod=i=>count?((i%count)+count)%count:0;
  const find=id=>id==null?-1:list.findIndex(t=>t.id===id);
  // The entrance follows playback. The gallery owns an independent browsing cursor.
  let scene=count?memory.scene:0;
  if(scene===2&&!s.currentTrack)scene=1;
  let index=Math.max(0,find(scene===1?memory.track:s.currentTrack?.id));
  const root=el('section','lr-room',area);
  document.body.classList.add('lr-on');
  const aborter=new AbortController();
  const on=(o,k,f,options={})=>o.addEventListener(k,f,{...options,signal:aborter.signal});
  const entry=el('div','lr-entry',root);
  const box=el('button','lr-box',entry);
  box.setAttribute('aria-label',count?'打开唱片长廊':'导入音乐');
  const slot=el('span','lr-slot',box);
  const sleeve=el('span','lr-sleeve',slot);
  const hero=el('img','lr-art',sleeve);
  hero.alt='';hero.draggable=false;hero.fetchPriority='high';
  el('i','lr-hinge',sleeve);
  el('i','lr-clasp',sleeve);
  el('i','lr-clasp lr-bottom',sleeve);
  const intro=!memory.entered&&!reduced()&&!scene;
  memory.entered=true;
  root.classList.toggle('lr-arrive',intro);
  root.classList.toggle('lr-still',reduced());
  const blue=el('div','lr-blue',root);
  const stage=el('div','lr-stage',root);
  const stack=el('div','lr-stack',stage);
  const controls=el('header','lr-head',root);
  const brand=el('button','lr-brand',controls,'<img src="/icon.svg?v=310" alt="" width="34" height="34">LiquidMusic');
  brand.title='返回收藏箱';brand.onclick=()=>goto(0);
  const back=btn(controls,'prev','返回',()=>goto(scene-1));
  const add=()=>$(s.guestMode?'btn-guest-local':'btn-open-folders')?.click();
  btn(controls,'search','搜索与试听',()=>$(s.guestMode?'btn-guest-extract':'btn-open-extract')?.click());
  btn(controls,'library','音乐库',library);
  if(!count)btn(controls,'add','导入音乐',add);
  else btn(controls,'grid','唱片墙',wall);
  const theme=btn(controls,'more','切换日间与夜间',()=>$('btn-theme').click());
  theme.innerHTML='<svg viewBox="0 0 24 24" stroke="currentColor" stroke-linecap="round" fill="none"><path class="lr-moon" d="M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z"/><g class="lr-sun"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></g></svg>';
  const gear=btn(controls,'settings','设置',()=>$('btn-open-settings').click());
  gear.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M10 2h4l.7 2.4 2.5 1.4 2.4-.5 2 3.5-1.7 2v2.4l1.7 2-2 3.5-2.4-.5-2.5 1.4L14 22h-4l-.7-2.4-2.5-1.4-2.4.5-2-3.5 1.7-2v-2.4l-1.7-2 2-3.5 2.4.5 2.5-1.4Z"/><circle cx="12" cy="12" r="3.6"/></svg>';
  const meta=el('div','lr-meta',root,'<h1></h1><p></p>');
  const wave=el('canvas','lr-wave',entry);
  wave.setAttribute('aria-hidden','true');
  const heart=el('button','lr-heart',meta,'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linejoin="round"><path d="M12 21 3.6 12.5C-2.1 6.4 6.4-1.5 12 5.4 17.6-1.5 26.1 6.4 20.4 12.5Z"/></svg>');
  heart.title='收藏';heart.setAttribute('aria-label','收藏');
  heart.onclick=async()=>{const tr=displayTrack();if(tr){await ctx.toggleFavorite(tr.id);label()}};
  const help=btn(controls,'more','操作提示（?）',()=>guide.hidden?showGuide():dismissGuide());
  help.classList.add('lr-help');
  help.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65"><circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4.4 2.65Q12 12.3 12 14" stroke-linecap="round"/><circle cx="12" cy="17" r="1" fill="currentColor" stroke="none"/></svg>';
  controls.insertBefore(help,gear);
  const guide=el('aside','lr-guide',root);
  guide.hidden=true;
  const hint=el('span','lr-hint',guide);
  hint.setAttribute('aria-live','polite');
  const closeHint=el('button','lr-dismiss',guide,'×');
  closeHint.title='不再提示';closeHint.setAttribute('aria-label','关闭操作提示');
  closeHint.onclick=()=>dismissGuide(7);
  const guideKey='lm.room.guide.2';
  let guideTimer=0,autoGuide=false,seen=0;
  try{seen=Number(localStorage.getItem(guideKey))||0}catch{}
  function dismissGuide(mask=1<<scene){
    clearTimeout(guideTimer);guide.hidden=true;help.setAttribute('aria-expanded','false');
    seen|=mask;
    try{localStorage.setItem(guideKey,String(seen))}catch{}
  }
  function showGuide(automatic=false){
    clearTimeout(guideTimer);
    if(automatic&&(seen&(1<<scene)))return;
    autoGuide=automatic;
    hint.textContent=scene===0?(count?'点击唱片，打开音乐长廊':'点唱片导入，或点右上角搜索'):
      scene===1?(count>1?'滑动浏览，点唱片播放':'点唱片播放'):
      s.lyricsTimeline?.length?'点歌词跳转，Esc 返回':'点封面返回长廊';
    guide.hidden=false;help.setAttribute('aria-expanded','true');
    if(automatic)guideTimer=setTimeout(()=>{if(!guide.matches(':hover,:focus-within'))dismissGuide()},10000);
  }
  const lyrics=el('div','lr-lyrics',stage);
  const left=btn(stage,'prev','上一张',()=>browse(-1));
  const right=btn(stage,'next','下一张',()=>browse(1));
  left.classList.add('lr-left');right.classList.add('lr-right');
  const nodes=new Map();
  let shownId=null,releaseTimer=0;
  const displayTrack=()=>scene===1?list[index]:s.currentTrack||list[0];
  function artwork(img,tr){
    const url=tr?cover(tr):'/icon.svg?v=310';
    if(img.dataset.source===url)return;
    img.dataset.source=url;
    img.onerror=()=>{img.onerror=null;img.src='/icon.svg?v=310'};
    img.src=url;
  }
  function label(){
    const tr=displayTrack();
    const title=tr?.title||'LiquidMusic',artist=tr?.artist||(tr?'':count?'我的收藏':'音乐收藏室');
    meta.querySelector('h1').textContent=title;
    meta.querySelector('p').textContent=artist;
    heart.hidden=!tr||tr.is_demo||tr.is_local_blob;
    heart.setAttribute('aria-pressed',String(!!tr?.favorite));
    meta.classList.toggle('lr-long-title',Array.from(title).length>16);
    meta.title=title+' · '+artist;
    if(scene===0){
      sleeve.classList.toggle('lr-brand-case',!tr);
      artwork(hero,tr);
    }
    root.classList.toggle('lr-browsing',scene===1&&!!s.currentTrack&&tr?.id!==s.currentTrack.id);
  }

  // A single card in playback. Only the nearest neighbours exist in the gallery.
  const locations=[0,385,502,600,685];
  function mount(){
    if(!scene)return;
    clearTimeout(releaseTimer);
    const current=displayTrack();
    const live=new Set();
    const before=scene===1?Math.min(4,Math.floor(count/2)):0;
    const after=scene===1?Math.min(4,Math.floor((count-1)/2)):0;
    for(let j=-before;j<=after;j++){
      const i=mod(index+j),tr=scene===2?current:list[i];
      if(!tr)continue;
      live.add(tr.id);
      let card=nodes.get(tr.id);
      if(!card){
        card=el('button','lr-item',stack);
        const pic=el('img','lr-cover',card);
        pic.alt='';pic.draggable=false;pic.decoding='async';
        card.setAttribute('aria-label',tr.title+' · '+tr.artist);
        el('i','lr-clasp',card);
        el('i','lr-clasp lr-bottom',card);
        nodes.set(tr.id,card);
      }
      card.dataset.track=i;
      card.tabIndex=j===0?0:-1;
      card.classList.toggle('lr-current',j===0);
      const pic=card.querySelector('.lr-cover');
      pic.fetchPriority=j===0?'high':'low';
      artwork(pic,tr);
      const a=Math.abs(j),d=Math.sign(j);
      const x=scene===2?397:j===0?800:800+d*locations[a];
      const y=j===0?365:409+a*2;
      const size=j===0?1:(.615-.066*a);
      card.style.zIndex=10-a;
      card.style.transform='translate3d('+x+'px,'+y+'px,0) perspective(1360px) rotateY('+(-d*54)+'deg) scale('+size+')';
      card.title=j===0&&scene===2?'返回长廊':tr.title;
    }
    for(const [id,card] of nodes)if(!live.has(id)){card.remove();nodes.delete(id)}
    const center=nodes.get(current?.id);
    if(center){
      if(!disc.parentNode||disc.parentNode!==center)center.prepend(disc);
      disc.hidden=scene===1;
      if(scene===2&&shownId!==current.id&&!reduced()){
        center.animate([{scale:'.94',opacity:.75},{scale:'1',opacity:1}],{duration:360,easing:'ease-out'});
      }
    }
    shownId=current?.id;
    memory.track=list[index]?.id;
    label();
  }
  const disc=el('span','lr-cd',stack,'<i></i>');
  disc.remove();
  function clearCards(){stack.replaceChildren();nodes.clear();shownId=null}
  function render(){
    memory.scene=scene;
    root.dataset.scene=['crate','gallery','lyrics'][scene];
    entry.inert=scene!==0;
    stage.inert=scene===0;
    back.hidden=scene===0;
    lyrics.inert=scene!==2;
    left.hidden=right.hidden=scene!==1||count<2;
    if(scene===0){
      label();
      if(nodes.size)releaseTimer=setTimeout(clearCards,reduced()?0:450);
    }else mount();
    syncText();
    guideTimer=setTimeout(()=>showGuide(true),reduced()?80:scene===0?1150:650);
  }
  function goto(k){
    if(scene===k||k<0||k>2)return;
    if(k===1&&!count){add();return}
    if(k===2&&!s.currentTrack)return;
    dismissGuide();
    root.classList.remove('lr-arrive');
    if(k===1&&scene===0)index=Math.max(0,find(s.currentTrack?.id));
    if(k===2)index=Math.max(0,find(s.currentTrack.id));
    const from=!scene&&k===1&&!reduced()?sleeve.getBoundingClientRect():null;
    scene=k;render();
    refreshWave();
    if(from){
      const card=nodes.get(list[index]?.id);
      if(!card)return;
      const scale=Math.min(root.clientWidth/1600,root.clientHeight/900);
      if(!scale)return;
      const x=(from.left+from.width/2-root.clientWidth/2)/scale+800;
      const y=(from.top+from.height/2-root.clientHeight/2)/scale+450;
      const start='translate3d('+x+'px,'+y+'px,0) perspective(1360px) rotateY(0deg) scale('+from.width/(491*scale)+')';
      card.animate([{transform:start},{transform:card.style.transform}],
        {duration:520,easing:'cubic-bezier(.22,.8,.24,1)'});
      for(const other of nodes.values()){
        if(other===card)continue;
        other.animate([{opacity:0,translate:'0 16px'},{opacity:1,translate:'0 0'}],
          {duration:420,delay:100,fill:'backwards',easing:'ease-out'});
      }
    }
  }
  function browse(d){
    if(scene!==1||count<2)return;
    index=mod(index+d);
    mount();
  }
  function choose(i){
    if(!scene){goto(1);return}
    if(scene===2){goto(1);return}
    const tr=list[i];if(!tr)return;
    index=i;
    if(s.currentTrack?.id!==tr.id)ctx.startPlaybackFromList(list,i);
    else if(audio.paused)ctx.smoothPlay().catch(()=>ctx.toast('请点击播放按钮'));
    goto(2);
  }
  box.onclick=()=>goto(1);
  on(document,'lm-track',e=>{
    const tr=e.detail;
    if(!tr)return;
    if(scene===2)index=Math.max(0,find(tr.id));
    if(scene)mount();else label();
  });
  on($('btn-play'),'click',e=>{
    if(s.currentTrack)return;
    e.stopImmediatePropagation();
    if(!count){add();return}
    ctx.startPlaybackFromList(list,scene===1?index:0);
  },{capture:true});
  on($('btn-open-lyrics'),'click',e=>{
    e.stopImmediatePropagation();
    goto(scene===2?1:s.currentTrack?2:1);
  },{capture:true});
  let drag=null,travel=0,lastWheel=-1000,wheel=0;
  on(stage,'pointerdown',e=>{
    if(e.button||!e.isPrimary||e.target.closest('.lr-lyrics,.lm-action'))return;
    const card=e.target.closest('.lr-item');
    drag={x:e.clientX,y:e.clientY,i:card?Number(card.dataset.track):null,moved:false};
    travel=0;stage.setPointerCapture(e.pointerId);
  });
  on(stage,'pointermove',e=>{
    if(!drag||!e.isPrimary)return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(Math.hypot(dx,dy)>7)drag.moved=true;
    if(!drag.moved||scene!==1)return;
    const dist=Math.abs(dx)>Math.abs(dy)?dx:dy;
    const step=Math.trunc(dist/Math.max(64,root.clientWidth*.075));
    if(step!==travel){browse(travel-step);travel=step}
  });
  on(stage,'pointercancel',()=>{drag=null});
  on(stage,'lostpointercapture',()=>{drag=null});
  on(stage,'pointerup',e=>{
    if(!drag||!e.isPrimary)return;
    const d=drag;drag=null;
    if(!d.moved&&d.i!==null&&Math.hypot(e.clientX-d.x,e.clientY-d.y)<=7)choose(d.i);
  });
  on(stage,'click',e=>{
    const b=e.target.closest('.lr-item');
    if(b&&e.detail===0)choose(+b.dataset.track);
  });
  on(root,'wheel',e=>{
    if(scene!==1||e.ctrlKey||e.target.closest('.lr-guide'))return;
    e.preventDefault();
    const now=performance.now();
    if(now-lastWheel<145)return;
    wheel+=(Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:e.deltaY)*(e.deltaMode===1?16:1);
    if(Math.abs(wheel)>32){browse(Math.sign(wheel));lastWheel=now;wheel=0}
  },{passive:false});
  on(document,'keydown',e=>{
    if(e.target.closest('input,textarea,select,[contenteditable]')||document.querySelector('.am-modal-bg:not([hidden])')||
      !$('queue-panel').hidden||!$('immersive-overlay').hidden||!$('ctx-menu').hidden)return;
    if(e.key==='?'){if(guide.hidden)showGuide();else dismissGuide()}
    else if(e.key==='Escape'&&!guide.hidden&&(!autoGuide||!scene))dismissGuide();
    else if(e.key==='Escape'&&scene)goto(scene-1);
    else if(scene===1&&(e.key==='ArrowLeft'||e.key==='ArrowRight'))browse(e.key==='ArrowLeft'?-1:1);
    else if(e.key==='Enter'&&!e.target.closest('button'))choose(index);
    else return;
    e.preventDefault();e.stopImmediatePropagation();
  },{capture:true});
  let lineKey='',active=-2;
  function syncText(){
    if(scene!==2)return;
    const timed=s.lyricsTimeline||[];
    const key=[s.currentTrack?.id,timed.length,s.lyricsPlainText,timed[0]?.text].join('|');
    if(key!==lineKey){
      lineKey=key;active=-2;lyrics.replaceChildren();
      if(timed.length){
        for(const line of timed){
          const b=el('button','lr-line',lyrics,esc(line.text));
          b.onclick=()=>{dismissGuide(4);audio.currentTime=Math.max(0,line.start*(s.lyricsRate||1)+(s.lyricsOffset||0));syncText()};
        }
      }else{
        el('p','',lyrics,esc(s.lyricsPlainText||'暂无歌词'));
        if(!s.lyricsPlainText&&!s.currentTrack?.is_demo)el('button','lr-find',lyrics,'查找歌词').onclick=()=>ctx.openLyricsPickerModal();
      }
    }
    if(!timed.length)return;
    const at=(audio.currentTime-(s.lyricsOffset||0))/(s.lyricsRate||1);
    const i=Math.max(0,timed.findLastIndex(v=>v.start<=at));
    if(i===active)return;
    active=i;
    Array.from(lyrics.children).forEach((n,j)=>{
      n.classList.toggle('lr-sung',i===j);
      n.style.opacity=[1,.65,.32][Math.abs(i-j)]||.18;
    });
    const b=lyrics.children[i];
    lyrics.scrollTo({top:b.offsetTop-(lyrics.clientHeight-b.clientHeight)/2,behavior:reduced()?'instant':'smooth'});
  }
  // A single shallow canvas follows the existing audio analyser. No second audio graph.
  const pen=wave.getContext('2d');
  let frame=0,last=0,phase=0,lift=0,glint=0;
  function refreshWave(){
    cancelAnimationFrame(frame);
    if(!scene&&pen&&!document.hidden)frame=requestAnimationFrame(drawWave);
  }
  function drawWave(now){
    const v=window.LM.visualizer?.getTelemetry();
    const live=!audio.paused&&!reduced()&&v?.effectiveMode!=='quiet';
    const low=v?.perfTier==='low';
    const dt=Math.min(80,now-last);
    if(live&&dt<(low?48:32)){refreshWave();return}
    last=now;
    lift+=((live?(v?.bass||0)*.6+(v?.beat||0)*.42:0)-lift)*.24;
    glint+=((live?(v?.treble||0)*2.4:0)-glint)*.34;
    if(live)phase+=dt*(.00058+.001*lift);
    const night=document.documentElement.dataset.theme==='dark';
    const w=wave.width,h=wave.height;
    pen.clearRect(0,0,w,h);
    pen.globalCompositeOperation=night?'lighter':'source-over';
    const colors=night?['#80ddff','#8d9aff','#49c6ff','#af91ff','#ffbda7','#82dcff','#ac90ff']:
      ['#77afff','#9494f5','#47b4f7','#b998ff','#ffadcf','#6bdbea','#989fff'];
    const ink=pen.createLinearGradient(0,0,w,0);
    colors.forEach((c,i)=>ink.addColorStop([0,.29,.52,.72,.84,.92,1][i],c));
    // Diffuse pools of light below the sharp spectral edges.
    for(const [x,y] of [[.53,.54],[.73,.69],[.96,.42]]){
      const bloom=pen.createRadialGradient(w*x,h*y,0,w*x,h*y,h*.34);
      bloom.addColorStop(0,x<.6?'#4bcfff':'#a48bff');
      bloom.addColorStop(1,'transparent');
      pen.globalAlpha=.16+glint*.16;
      pen.fillStyle=bloom;
      pen.fillRect(w*x-h*.34,0,h*.68,h);
    }
    const lines=low?16:32;
    for(let i=0;i<=lines;i++){
      const t=i/lines,edge=i===0||i===lines;
      pen.beginPath();
      const offset=Math.sin(phase+t*2)*.036;
      const amp=1+lift*.42+Math.sin(phase*1.4+t*3)*.075;
      pen.moveTo(0,h*(.33+.09*t+offset));
      pen.bezierCurveTo(w*.18,h*(.91-.3*t),w*.35,h*(.18+.35*t),w*.55,h*(.54+offset));
      pen.bezierCurveTo(w*.74,h*(.54+amp*(.54-t*.7)),w*.8,h*(.05+t*.55+offset*2),w,h*(.21+t*.55+offset));
      pen.strokeStyle=ink;
      pen.globalAlpha=(night?1:.74)*(edge ? .66 : ((i%4===0 ? .14 : .037)+.04*glint));
      pen.lineWidth=edge?1.7:i%4===0?1:5;
      pen.stroke();
      if(edge){
        pen.globalAlpha=.065+glint*.05;
        pen.lineWidth=16;pen.stroke();
        pen.globalAlpha=.48;pen.lineWidth=.8;pen.strokeStyle='#fff';pen.stroke();
      }
    }
    if(live||lift>.005||glint>.005)refreshWave();
  }
  function status(){root.classList.toggle('lr-playing',!audio.paused);refreshWave()}
  on(document,'visibilitychange',refreshWave);
  on(matchMedia('(prefers-reduced-motion: reduce)'),'change',refreshWave);
  const appearance=new MutationObserver(refreshWave);
  appearance.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','data-visualizer']});
  on(audio,'play',status);on(audio,'pause',status);on(audio,'timeupdate',syncText);on(audio,'seeked',syncText);
  const obs=new MutationObserver(()=>{lineKey='';syncText()});
  obs.observe($('imm-lyrics'),{childList:true});
  const nowPlaying=btn(root,'play','回到正在播放',()=>{
    const i=find(s.currentTrack?.id);
    if(i<0)goto(2);
    else{index=i;mount()}
  });
  nowPlaying.classList.add('lr-return');
  nowPlaying.innerHTML=icon('prev')+'<span>回到当前歌曲</span>';
  function fit(){
    const w=root.clientWidth,h=root.clientHeight;
    const scale=Math.min(w/1600,h/900);
    wave.width=Math.min(1920,Math.round(w*devicePixelRatio));
    wave.height=Math.min(560,Math.round(h*.42*devicePixelRatio));
    refreshWave();
    stage.style.transform='translate(-50%,-50%) scale('+scale+')';
  }
  const size=new ResizeObserver(fit);size.observe(root);
  fit();render();status();
  return ()=>{
    cancelAnimationFrame(frame);appearance.disconnect();aborter.abort();obs.disconnect();size.disconnect();
    clearTimeout(guideTimer);clearTimeout(releaseTimer);
    document.body.classList.remove('lr-on');root.remove();
  };
};
