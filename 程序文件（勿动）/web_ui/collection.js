'use strict';
window.createCollection = function(ctx) {
  const {state:s,esc,renderView,renderSidebarDynamic,renderTable,resolveTrackCoverUrl:cover,
    buildVinylRecords,crystalCaseMarkup,openVinylShowcase,startPlaybackFromList,stableHash32} = ctx;
  const $ = id => document.getElementById(id);
  const el = (tag,cls,parent,html='') => {
    const node = document.createElement(tag);
    node.className=cls; node.innerHTML=html; parent.append(node); return node;
  };
  const icons={
    home:'M3 10 12 3l9 7v10h-6v-7H9v7H3Z',
    search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
    library:'M4 4v16M9 4v16M14 5l5 15',
    settings:'M3 7h5m4 0h9M3 17h10m4 0h4M12 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    play:'M7 4l13 8-13 8Z',next:'M9 5l7 7-7 7',prev:'M15 5l-7 7 7 7',
    grid:'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
    more:'M4 12h.1m7.9 0h.1m7.9 0h.1',add:'M4 12h16M12 4v16',
    songs:'M3 6h18M3 12h18M3 18h18',mix:'M3 6c9 0 9 12 17 12m-3-3 3 3-3 3M3 18c3 0 5-2 7-4m4-5q3-3 6-3l-3-3m3 3-3 3',
  };
  const icon=k=>'<svg aria-hidden="true" viewBox="0 0 24 24" fill="'+(k==='play'?'currentColor':'none')+'" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.8"><path d="'+icons[k]+'"/></svg>';
  function btn(host,k,label,action,visible=false) {
    const b=el('button','lm-action',host,icon(k)+(visible?'<span>'+esc(label)+'</span>':''));
    b.title=label; b.setAttribute('aria-label',label); b.onclick=action; return b;
  }
  const mode=()=>innerWidth<=760 || (innerHeight<=500 && matchMedia('(pointer:coarse)').matches)?'phone':
    (innerWidth<=1440 && matchMedia('(pointer:coarse)').matches)?(innerWidth>innerHeight?'wide':'portrait'):'desktop';
  let device=mode(), cleanup=()=>{},source=null, page='home', query='', tilt=false;
  const main=$('am-main'),area=$('content-area');
  const top=el('header','lm-header',main),nav=el('nav','lm-nav',document.body);
  main.insertBefore(top,main.firstChild);
  const go=(view,param='')=>{
    s.view=view;s.viewParam=param;s.search='';$('search-input').value='';
    if(view==='playlist') s.playlistTempSortBy='default';
    renderSidebarDynamic(); renderView();main.scrollTop=0;
  };
  const route=(tab)=>{page=tab;if(device==='portrait'&&tab==='home'){showWall=true;s.shelfMode='shelf'}query='';go(tab==='home'?'recent':'songs');if(tab==='search')searchField.focus()};
  $('gallery-mode-seg').addEventListener('click',e=>{
    if(e.target.closest('[data-shelf-mode="shelf"]'))showWall=false;
  },true);
  document.addEventListener('keydown',e=>{
    if((device==='phone'||showWall)&&s.view==='recent'&&['ArrowLeft','ArrowRight','Enter'].includes(e.key)
      && !e.target.closest('input,textarea,button,select,[contenteditable]')&& !$('vinyl-showcase').classList.contains('is-open'))
      e.stopImmediatePropagation();
  },true);
  const tabs=['home','search','library'].map((k,i)=>btn(nav,k,['主页','搜索','音乐库'][i],()=>route(k),true));
  const searchField=document.createElement('input');
  searchField.type='search';searchField.placeholder='搜索歌曲、艺人、专辑';
  searchField.setAttribute('aria-label',searchField.placeholder);
  let typing;
  searchField.oninput=()=>{query=searchField.value;clearTimeout(typing);typing=setTimeout(()=>{
    if(page==='search'&&top.contains(searchField)){s.search=query;$('search-input').value=query;renderView();main.scrollTop=0}
  },110)};
  function reset(){
    cleanup();cleanup=()=>{};source=null;
    if(document.activeElement!==searchField||page!=='search')top.hidden=true;
    nav.hidden=true;
    main.classList.remove('lm-touch','lm-wall-mode');
    document.body.dataset.lmDevice=device;
    document.body.classList.toggle('lm-phone',device==='phone');
    $('gallery-mode-seg').querySelectorAll('.lm-action').forEach(b=>b.remove());
  }
  window.addEventListener('resize',()=>{
    const next=mode();if(next===device)return;
    clearTimeout(typing);device=next;showWall=device==='portrait';page=s.view==='recent'?'home':s.search?'search':'library';query=s.search;
    renderView();
  });
  function touchView(list,heading,home) {
    main.classList.remove('is-gallery-mode');main.classList.add('lm-touch');
    $('gallery-topbar').hidden=$('page-header').hidden=true;
    if(home)page='home';
    else if(s.view!=='songs'||page==='home')page='library';
    nav.hidden=top.hidden=false;
    tabs.forEach((b,i)=>b.setAttribute('aria-current',String(['home','search','library'][i]===page)));
    if(page==='search'&&top.contains(searchField)&&!top.hidden&&document.activeElement===searchField){
      if(list.length)renderTable(area,list);
      else area.innerHTML='<div class="empty-box">曲库中没有匹配的歌曲</div>';
      return;
    }
    const restore=document.activeElement===searchField;
    top.replaceChildren();
    const head=el('div','lm-head',top);
    const sub=page==='library'&&s.view!=='songs';
    if(sub)btn(head,'prev','返回音乐库',()=>route('library'));
    el('h1','',head,esc(home?'现在听':page==='search'?'搜索':sub?heading:'音乐库'));
    if(home&&list.length)btn(head,'mix','随机播放',()=>$('btn-shuffle-view').click());
    if(home&&!list.length)btn(head,'add','导入音乐',()=>$(s.guestMode?'btn-guest-local':'btn-open-folders')?.click(),true);
    if(page==='library')btn(head,'add','导入音乐',()=>$(s.guestMode?'btn-guest-local':'btn-open-folders')?.click());
    btn(head,'settings','设置',()=>$('btn-open-settings').click());
    if(page==='search'){
      const box=el('div','lm-search',top,icon('search'));
      box.append(searchField);searchField.value=query;
      btn(top,'search','在线搜索与试听',()=>{
        $(s.guestMode?'btn-guest-extract':'btn-open-extract').click();
        $('smart-input').value=query;$('smart-input').focus();
        if(query.trim()) $('btn-smart-go').click();
      },true);
      if(restore)searchField.focus({preventScroll:true});
    } else if(home) {
      const rail=el('div','lm-rail',top);
      list.slice(0,10).forEach((track,i)=>{
        const b=el('button','lm-feature',rail,'<img alt="" src="'+esc(cover(track))+'"><i>'+icon('play')+'</i><strong>'+esc(track.title)+'</strong><small>'+esc(track.artist)+'</small>');
        b.onclick=()=>startPlaybackFromList(list,i);
      });
      const line=el('div','lm-line',top,'<h2>最近添加</h2>');
      btn(line,'next','全部',()=>route('library'),true);
    } else {
      if(!sub){
        const chips=el('div','lm-chips',top);
        for(const [view,label] of [['favorites','收藏'],['hires','Hi-Res'],['archive','本地']]){
          el('button','',chips,label).onclick=()=>go(view);
        }
        for(const pl of s.playlists)el('button','',chips,esc(pl.name)).onclick=()=>go('playlist',pl.id);
      }
      const line=el('div','lm-line',top);
      btn(line,'play','播放全部',()=>$('btn-play-view').click(),true);
      btn(line,'mix','随机播放',()=>$('btn-shuffle-view').click());
      if(!s.guestMode&&list.length)btn(line,'songs','选择',()=>$('btn-select-mode').click(),true);
    }
    if(list.length)renderTable(area,list);
    else area.innerHTML='<div class="empty-box">'+(page==='search'?'曲库中没有匹配的歌曲':'这里还没有歌曲')+'</div>';
  }

  const tones=new Map();
  function tint(img,host,tr){
    const key=tr.id+'|'+img.src;
    const h=stableHash32(String(tr.id))%360;
    host.style.setProperty('--ink','hsl('+h+' 32% 72%)');
    const apply=rgb=>host.style.setProperty('--ink',rgb);
    if(tones.has(key))return apply(tones.get(key));
    const sample=()=>{
      try{
        const c=document.createElement('canvas');c.width=c.height=10;
        const g=c.getContext('2d');g.drawImage(img,0,0,10,10);
        const d=g.getImageData(0,0,10,10).data, rgb=[0,0,0];
        for(let i=0;i<400;i++)if(i%4!==3)rgb[i%4]+=d[i];
        const color='rgb('+rgb.map(v=>Math.round(84+v*.006)).join(',')+')';
        if(tones.size>256)tones.delete(tones.keys().next().value);
        tones.set(key,color);apply(color);
      }catch{/* local artwork can have an opaque origin */}
    };
    if(img.complete&&img.naturalWidth)sample();else img.addEventListener('load',sample,{once:true});
  }
  function titles(r){
    const tr=r.tracks[0];
    return r.isSingle?[tr.title,tr.artist]:[r.title,r.tracks.length+' 首作品'];
  }

  // Keep the original jewel case markup and place only its printed insert and cover on the hinge.
  function makeBox(host,r){
    const [title,artist]=titles(r);
    const box=el('div','lm-box',host,crystalCaseMarkup(r));
    const shell=box.firstElementChild;
    const lid=el('div','lm-lid',shell);
    lid.append(shell.querySelector('.crystal-art'),shell.querySelector('.j-cover'));
    const img=lid.querySelector('img');
    tint(img,host,r.coverTrack);
    el('div','lm-paper',lid,'<img alt="" src="'+esc(img.src)+'"><strong>'+esc(title)+'</strong><small>'+esc(artist)+'</small>');
    el('div','lm-tray',shell,'<div class="lm-record"><img alt="" src="'+esc(img.src)+'"></div>');
    return box;
  }
  function shelf(records){
    const count=records.length;
    let index=Math.max(0,Math.min(count-1,Math.round(s.shelfTarget)));
    const stage=el('div','lm-stage',area);
    const deck=el('div','lm-deck',stage);
    const base=el('div','lm-lead',stage);
    const cap=el('div','lm-caption',stage);
    const prev=btn(cap,'prev','上一张',()=>move(-1));
    const info=el('div','lm-info',cap);
    const next=btn(cap,'next','下一张',()=>move(1));
    const change=btn($('gallery-mode-seg'),'settings','切换排列',()=>{tilt=!tilt;layout()});
    change.classList.add('lm-layout');
    const reduce=()=>matchMedia('(prefers-reduced-motion: reduce)').matches||window.LM.motion?.effectiveMotionLevel()==='off';
    const clock={hover:190,grace:140,open:680,close:470,hold:460};
    let raf=0,last=0,current=-1,p=0,want=-1,box,from,slot,hover=-1,wait,leave,drag,hold,spin;
    const mod=n=>(n%count+count)%count;
    const node=i=>deck.querySelector('[data-disc="'+i+'"]');
    function caption(i){
      const [title,artist]=titles(records[i]);
      info.innerHTML='<strong>'+esc(title)+'</strong><small>'+esc(artist)+'　·　'+(i+1)+' / '+count+'</small>';
      info.title=title+' · '+artist;
    }
    function layout(){
      stage.classList.toggle('lm-tilt',tilt);
      change.setAttribute('aria-pressed',String(tilt));
      const width=stage.clientWidth,height=stage.clientHeight;
      const size=Math.min(width*.365,height*.55,366);
      stage.style.setProperty('--caseH',size+'px');
      stage.style.setProperty('--step',Math.min(60,Math.max(35,width*.048))+'px');
    }
    function build(){
      deck.replaceChildren();base.replaceChildren();
      layout();caption(index);
      s.shelfTarget=s.shelfFocus=index;
      $('gallery-eyebrow').textContent='COLLECTION · '+String(count).padStart(2,'0');
      const left=Math.min(14,Math.floor(count/2)),right=Math.min(14,count-1-left);
      for(let j=-left;j<=right;j++){
        const i=mod(index+j),r=records[i];
        const [title,artist]=titles(r);
        if(!j){
          base.dataset.disc=i;source=base;makeBox(base,r);
          base.setAttribute('aria-label',title);continue;
        }
        const side=el('div','lm-spine',deck,'<b>'+String(i+1).padStart(2,'0')+'</b><strong>'+esc(title)+'</strong><small>'+esc(artist)+'</small><img alt="" src="'+esc(cover(r.coverTrack))+'">');
        side.dataset.disc=i;side.style.setProperty('--side',Math.sign(j));
        side.style.setProperty('--n',Math.abs(j)-.5);
        side.style.zIndex=20-Math.abs(j);
        side.setAttribute('aria-label',title+' · '+artist);
        tint(side.lastElementChild,side,r.coverTrack);
      }
      prev.disabled=next.disabled=count<=1;
    }
    function finish(){
      if(box)box.remove();box=null;
      slot?.classList.remove('lm-picked');slot=null;
      deck.querySelectorAll('.lm-yield').forEach(n=>n.classList.remove('lm-yield'));
      stage.classList.remove('lm-active');current=-1;p=0;caption(index);source=base;
    }
    function start(i){
      current=i;slot=i===index?base:node(i);
      const rect=slot.getBoundingClientRect(),ref=stage.getBoundingClientRect();
      from={x:rect.left+rect.width/2-ref.left-ref.width/2,y:rect.top+rect.height/2-ref.top-ref.height*.435};
      slot.classList.add('lm-picked');
      if(i!==index){
        for(const [n,d] of [[slot.previousElementSibling,-1],[slot.nextElementSibling,1]]){
          if(n){n.style.setProperty('--away',d);n.classList.add('lm-yield')}
        }
      }
      stage.classList.add('lm-active');caption(i);
      box=el('div','lm-floating',stage);
      box.dataset.disc=i;makeBox(box,records[i]);source=box;
    }
    const ease=x=>{x=Math.max(0,Math.min(1,x));return x*x*(3-2*x)};
    function frame(t){
      raf=0;
      if(current<0&&want<0)return;
      if(current<0)start(want);
      const dt=reduce()?1000:Math.min(48,t-last||16);last=t;
      p=Math.min(1,Math.max(0,p+(want===current?dt/clock.open:-dt/clock.close)));
      const fly=ease(p/.54),open=ease((p-.38)/.62);
      const size=parseFloat(stage.style.getPropertyValue('--caseH'));
      const x=from.x*(1-fly)+size*.49*open;
      box.style.transform='translate3d('+x+'px,'+from.y*(1-fly)+'px,0) rotateY('+((current===index?0:Math.sign(from.x)*78)*(1-fly))+'deg) scale('+(current===index?1:.8+.2*fly)+')';
      box.querySelector('.lm-lid').style.transform='rotateY('+(-168*open)+'deg)';
      if(!p)finish();
      if(current!==want || (current>=0&&p<1))raf=requestAnimationFrame(frame);
    }
    function aim(i){
      want=i;
      if(!raf && (i!==current||p<1)){last=performance.now();raf=requestAnimationFrame(frame)}
    }
    function cancel(){
      clearTimeout(wait);clearTimeout(leave);clearTimeout(hold);clearTimeout(spin);
      cancelAnimationFrame(raf);raf=0;hover=want=-1;finish();
    }
    function move(delta,auto=false){
      if(count<2||s.showcaseRecord)return;
      cancel();index=mod(index+delta);build();
      if(!reduce())stage.animate([{translate:(Math.sign(delta)*21)+'px 0'}, {translate:'0px 0'}],{duration:205,easing:'ease-out'});
      if(auto)spin=setTimeout(()=>aim(index),270);
    }
    const target=e=>e.target.closest('[data-disc]');
    const id=e=>target(e)?Number(target(e).dataset.disc):-1;
    function release(){
      hover=-1;clearTimeout(wait);clearTimeout(leave);leave=setTimeout(()=>aim(-1),clock.grace);
    }
    stage.onpointerleave=()=>{if(!drag&&!s.showcaseRecord)release()};
    stage.onpointermove=e=>{
      if(drag){
        const dx=e.clientX-drag.x;
        if(Math.hypot(dx,e.clientY-drag.y)>9){drag.moved=true;clearTimeout(hold)}
        if(drag.moved && Math.abs(dx)>64){move(-Math.sign(dx));drag.x=e.clientX}
        return;
      }
      if(e.pointerType!=='mouse'||s.showcaseRecord)return;
      const i=id(e);
      if(current>=0&&i!==current&&slot&&box){
        const a=slot.getBoundingClientRect(),b=box.getBoundingClientRect();
        if(e.clientY>Math.max(a.top,b.top)&&e.clientY<Math.min(a.bottom,b.bottom)&&
          e.clientX>=Math.min(a.left,b.left)&&e.clientX<=Math.max(a.right,b.right)&&(i<0||i===index)){
          clearTimeout(leave);return;
        }
      }
      if(i===hover)return;
      if(i<0)return release();
      clearTimeout(wait);clearTimeout(leave);hover=i;
      if(i===current)aim(i);
      else wait=setTimeout(()=>aim(i),clock.hover);
    };
    stage.onpointerdown=e=>{
      if(e.button!==0||!e.isPrimary||e.target.closest('button'))return;
      clearTimeout(wait);clearTimeout(leave);clearTimeout(spin);
      drag={x:e.clientX,y:e.clientY,i:id(e)};
      stage.setPointerCapture(e.pointerId);
      if(drag.i>=0)hold=setTimeout(()=>{
        drag.held=true;
        const tracks=records[drag.i].tracks;
        if(!tracks.includes(s.currentTrack)||ctx.audio.paused)startPlaybackFromList(tracks,0);
        aim(drag.i);
      },clock.hold);
    };
    function enter(i){
      clearTimeout(wait);clearTimeout(leave);clearTimeout(spin);
      if(i<0||s.showcaseRecord)return;
      const r=records[i], [title,artist]=titles(r);
      source=i===current?box:i===index?base:node(i);
      if(i!==current && current>=0){cancel();source=i===index?base:node(i)}
      openVinylShowcase({...r,title,artist},source,i);
    }
    stage.onpointerup=e=>{
      if(!drag||!e.isPrimary)return;
      const d=drag;drag=null;clearTimeout(hold);
      if(d.moved){if(e.pointerType!=='mouse')spin=setTimeout(()=>aim(index),280)}
      else if(!d.held)enter(d.i);
    };
    stage.onpointercancel=()=>{drag=null;clearTimeout(hold);release()};
    let wheel=0;
    stage.onwheel=e=>{
      if(e.ctrlKey)return;e.preventDefault();
      wheel+=Math.abs(e.deltaX)>Math.abs(e.deltaY)?e.deltaX:e.deltaY;
      if(Math.abs(wheel)>=45){move(Math.sign(wheel));wheel=0}
    };
    const keys=e=>{
      if(s.showcaseRecord||!$('immersive-overlay').hidden||e.target.closest('input,textarea,button,select,[contenteditable]')||
        document.querySelector('.am-modal-bg:not([hidden])'))return;
      if(!['ArrowLeft','ArrowRight','Enter','Escape'].includes(e.key))return;
      if(e.key==='Escape'&&current<0)return;
      e.stopImmediatePropagation();e.preventDefault();
      if(e.key==='Enter')enter(current<0?index:current);
      else if(e.key==='Escape')release();
      else move(e.key==='ArrowRight'?1:-1);
    };
    document.addEventListener('keydown',keys,true);
    const observer=new ResizeObserver(layout);observer.observe(stage);
    const back=new MutationObserver(()=>{if($('vinyl-showcase').hidden)release()});
    back.observe($('vinyl-showcase'),{attributes:true,attributeFilter:['hidden']});
    build();
    cleanup=()=>{cancel();observer.disconnect();back.disconnect();document.removeEventListener('keydown',keys,true)};
  }
  let showWall=device==='portrait', columns=4, scrollWall=0;
  function wall(records){
    const scroller=el('div','lm-wall',area);
    const grid=el('div','lm-wall-grid',scroller);
    $('gallery-eyebrow').textContent='唱片墙 · '+records.length;
    let frame,initial,ignore=false;
    const pitch=()=>Math.floor((scroller.clientWidth+18)/columns)+62;
    function paint(){
      const row=pitch();
      const start=Math.max(0,Math.floor(scroller.scrollTop/row)-1);
      const end=Math.ceil((scroller.scrollTop+scroller.clientHeight)/row)+1;
      grid.style.height=Math.ceil(records.length/columns)*row+'px';
      const first=start*columns,last=Math.min(end*columns,records.length);
      const live=new Map(Array.from(grid.children,b=>[Number(b.dataset.key),b]));
      for(const [i,b] of live)if(i<first||i>=last)b.remove();
      for(let i=first;i<last;i++){
        const r=records[i],[title,artist]=titles(r);
        const b=live.get(i)||el('button','lm-album',grid,'<img alt="" src="'+esc(cover(r.coverTrack))+'"><strong>'+esc(title)+'</strong><small>'+esc(artist)+'</small>');
        b.dataset.key=i;
        b.style.cssText='width:'+(row-80)+'px;left:'+(i%columns)*(row-62)+'px;top:'+Math.floor(i/columns)*row+'px';
        b.onclick=()=>{
          if(ignore)return;
          scrollWall=scroller.scrollTop;
          const before=b.firstElementChild.getBoundingClientRect();
          s.shelfTarget=s.shelfFocus=i;showWall=false;renderView();
          const current=area.querySelector('.crystal-card[data-slot-offset="0"] .crystal-case');
          if(current&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
            const box=current.getBoundingClientRect();
            const scale=before.width/Math.max(1,box.width);
            current.animate([{opacity:.35,scale:String(scale)},{opacity:1,scale:'1'}],{duration:430,easing:'cubic-bezier(.2,.72,.22,1)'});
          }
          const lead=area.querySelector('.lm-lead');
          if(!lead||matchMedia('(prefers-reduced-motion: reduce)').matches)return;
          const after=lead.getBoundingClientRect();
          lead.animate([{transformOrigin:'top left',transform:'translate('+(before.x-after.x)+'px,'+(before.y-after.y)+'px) scale('+before.width/after.width+')'},{transformOrigin:'top left',transform:'none'}],{duration:450,easing:'cubic-bezier(.2,.72,.22,1)'});
        };
      }
    }
    function schedule(){cancelAnimationFrame(frame);frame=requestAnimationFrame(paint)}
    scroller.onscroll=schedule;
    const zoom=(n,y)=>{
      n=Math.min(8,Math.max(2,n));if(n===columns)return;
      const anchor=(scroller.scrollTop+y)/pitch()*columns;
      columns=n;paint();scroller.scrollTop=anchor/columns*pitch()-y;paint();
    };
    scroller.onwheel=e=>{if(e.ctrlKey){e.preventDefault();zoom(columns+Math.sign(e.deltaY),e.clientY-scroller.getBoundingClientRect().top)}};
    const gap=t=>Math.hypot(t[0].clientX-t[1].clientX,t[0].clientY-t[1].clientY);
    scroller.addEventListener('touchstart',e=>{
      if(e.touches.length===2){initial=gap(e.touches)*columns;ignore=true}
    },{passive:true});
    scroller.addEventListener('touchmove',e=>{
      if(e.touches.length!==2||!initial)return;
      e.preventDefault();zoom(Math.round(initial/gap(e.touches)),(e.touches[0].clientY+e.touches[1].clientY)/2-scroller.getBoundingClientRect().top);
    },{passive:false});
    scroller.ontouchend=scroller.ontouchcancel=e=>{if(!e.touches.length){initial=0;setTimeout(()=>ignore=false,220)}};
    const observer=new ResizeObserver(schedule);observer.observe(scroller);
    paint();scroller.scrollTop=scrollWall;paint();
    cleanup=()=>{scrollWall=scroller.scrollTop;observer.disconnect();cancelAnimationFrame(frame)};
  }
  function render(host,list,heading,home){
    if(device==='phone'||device==='portrait'&&(!home||!list.length)){touchView(list,heading,home);return true}
    if(!home||s.shelfMode!=='shelf'&&device!=='portrait')return false;
    if(!list.length){
      if(device!=='desktop')return false;
      showWall=false;
    }
    if(device==='portrait'){
      page='home';nav.hidden=false;
      tabs.forEach((b,i)=>b.setAttribute('aria-current',String(i===0)));
    }
    // 桌面端默认保持极简 2 态视图切换（琉璃架 / 网格），不再额外注入重复的 `||\` 图标
    if(device==='desktop'&&!showWall)return false;
    const seg=$('gallery-mode-seg');
    if(device==='portrait'){
      btn(seg,'settings','设置',()=>$('btn-open-settings').click());
      const wallButton=btn(seg,'grid',showWall?'唱片架':'唱片墙',()=>{showWall=!showWall;renderView()});
      wallButton.setAttribute('aria-pressed',String(showWall));
      seg.prepend(wallButton);
    }
    const records=buildVinylRecords(list);
    s.shelfRecords=records;
    area.replaceChildren();
    if(showWall)wall(records);else shelf(records);
    return true;
  }
  function locate(id){
    showWall=false;
  }
  return {render,reset,locate,source:()=>source};
};
