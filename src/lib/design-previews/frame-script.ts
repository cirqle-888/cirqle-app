/**
 * Design previews — the comment layer that runs inside the design.
 *
 * The design is untrusted HTML in a sandboxed frame with an opaque origin, so
 * the viewer cannot look inside it: it cannot tell where the client tapped,
 * and cannot draw a pin that scrolls with the page. This script, added to
 * every HTML page of a design (rules.ts, injectPreviewScript), does both from
 * the inside and talks to the viewer with postMessage.
 *
 *   viewer → frame   hello            "are you there?"
 *                    state            whether a comment is being placed, and the
 *                                     pins of this page (number, place, colour)
 *                    show             scroll to pin n and pulse it
 *   frame → viewer   ready            a page has loaded: its path and width
 *                    place            the client tapped here (while placing)
 *                    open             the client tapped pin n
 *                    cancel           Escape was pressed inside the design
 *
 * WHAT CROSSES THE BOUNDARY. Into the frame go numbers and places only: never
 * a comment's words or a name, because the design's own scripts can read
 * anything this script is told. Out of the frame come a place and a few words
 * of the design near it, which the viewer parses as untrusted
 * (comments.ts, parseFrameMessage) since the design can post the same shapes.
 * The script only listens to its parent window, and does nothing at all when
 * the page is opened in a tab of its own.
 *
 * WHERE A PIN IS. A tap is recorded twice: as the element under it plus the
 * spot inside that element (so the pin follows the element when the layout
 * changes with the screen's width), and as a spot on the page (used when the
 * element cannot be found again, and only at about the same width). A pin
 * whose element is hidden, or scrolled out of a scrolling box, is not drawn.
 *
 * While a comment is being placed, a tap goes to the viewer and nowhere else:
 * links, buttons and the design's own handlers are held back, so choosing a
 * spot never navigates or opens a menu. Scrolling is left alone.
 *
 * Plain ES5, no dependencies, and no line comments inside the source (it is
 * compacted by trimming lines). It must never contain a closing script tag.
 *
 * This file imports nothing, so rules.ts (which adds the script to a page) and
 * comments.ts (which parses what it sends) can both import it.
 */
/** Marks a message as this script's. A design's own script can write it too: it earns no trust, only parsing. */
export const FRAME_MARK = 'cirqle-preview-frame'
/** Marks a message as the viewer's. */
export const VIEWER_MARK = 'cirqle-preview-viewer'
/** The longest anchor the script will write, and the longest the server will store. */
export const ANCHOR_MAX = 1200

const SOURCE = String.raw`
(function(){
var P=window.parent;
if(!P||P===window)return;
var B=__BASE__,IN=__IN__,OUT=__OUT__,MAXA=__MAXA__;
var D=document,R=D.documentElement;
var mode=false,pins=[],box=null,css=null,queued=0,fresh=false,timers=[],wait=0;
var ID=/^[A-Za-z][A-Za-z0-9_-]{0,63}$/,TAG=/^[A-Za-z][A-Za-z0-9-]{0,40}$/;
var COLORS={open:['#f59e0b','#1f1300'],done:['#10b981','#022c1e'],draft:['#6366f1','#ffffff']};
function send(m){m.cirqle=OUT;try{P.postMessage(m,'*')}catch(e){}}
function clamp(v){return v<0?0:v>1?1:v}
function page(){
var p=location.pathname;
if(p.indexOf(B)!==0)return '';
p=p.slice(B.length);
try{p=decodeURIComponent(p)}catch(e){return ''}
if(!p||p.charAt(p.length-1)==='/')p+='index.html';
return p;
}
function vw(){return Math.round(window.innerWidth||R.clientWidth||0)}
function docW(){return Math.max(R.scrollWidth||0,D.body?D.body.scrollWidth:0,R.clientWidth||0,1)}
function sx(){return window.pageXOffset||R.scrollLeft||0}
function sy(){return window.pageYOffset||R.scrollTop||0}
function hello(){var p=page();if(p)send({type:'ready',page:p,width:vw()})}
function anchorOf(el){
var steps=[],start=null;
while(el&&el.nodeType===1&&el!==D.body&&el!==R){
if(el.id&&ID.test(el.id)&&D.getElementById(el.id)===el){start='#'+el.id;break}
var tag=el.localName,par=el.parentElement;
if(!par||!TAG.test(tag))return null;
var i=1,s=el;
while((s=s.previousElementSibling))i++;
if(i>9999)return null;
steps.unshift(tag+':nth-child('+i+')');
if(steps.length>40)return null;
el=par;
}
if(!start){if(el!==D.body)return null;start='body'}
var a=start+(steps.length?'>'+steps.join('>'):'');
return a.length<=MAXA?a:null;
}
function nearText(el,x,y){
var t='';
try{
if(el.alt)t=el.alt;
else if(el.getAttribute('aria-label'))t=el.getAttribute('aria-label');
else if(el.placeholder)t=el.placeholder;
else{
t=el.innerText||el.textContent||'';
if(t.length>160){
var n=null;
if(D.caretPositionFromPoint){var c=D.caretPositionFromPoint(x,y);n=c&&c.offsetNode}
else if(D.caretRangeFromPoint){var r=D.caretRangeFromPoint(x,y);n=r&&r.startContainer}
t=n&&n.nodeType===3?(n.nodeValue||''):'';
}
}
if(!t&&el.currentSrc)t=el.currentSrc.split('?')[0].split('/').pop();
}catch(e){}
return String(t||'').slice(0,300);
}
function pinOf(node){
while(node&&node!==box){
if(node.nodeType===1&&node.getAttribute('data-n'))return +node.getAttribute('data-n');
node=node.parentNode;
}
return 0;
}
function onClick(e){
var t=e.target;
if(box&&t&&box.contains(t)){
e.preventDefault();e.stopImmediatePropagation();
var n=pinOf(t);
if(n>0)send({type:'open',n:n});
return;
}
if(!mode)return;
e.preventDefault();e.stopImmediatePropagation();
var el=t&&t.nodeType===1?t:(t&&t.parentElement)||null;
var pin={page:page(),x:clamp((e.clientX+sx())/docW()),y:Math.max(0,Math.round(e.clientY+sy())),width:vw(),near:el?nearText(el,e.clientX,e.clientY):''};
var a=el?anchorOf(el):null;
if(a){
var r=el.getBoundingClientRect();
if(r.width>0&&r.height>0){pin.anchor=a;pin.ax=clamp((e.clientX-r.left)/r.width);pin.ay=clamp((e.clientY-r.top)/r.height)}
}
send({type:'place',pin:pin});
}
addEventListener('click',onClick,true);
['mousedown','mouseup','pointerdown','pointerup','touchstart','touchend','dblclick','auxclick','contextmenu','submit'].forEach(function(name){
var soft=name.indexOf('touch')===0;
addEventListener(name,function(e){
if(!mode||(box&&e.target&&box.contains(e.target)))return;
e.stopImmediatePropagation();
if(!soft&&name!=='mousedown'&&name!=='mouseup'&&name!=='pointerdown'&&name!=='pointerup')e.preventDefault();
},soft?{capture:true,passive:true}:true);
});
addEventListener('keydown',function(e){if(mode&&(e.key==='Escape'||e.keyCode===27))send({type:'cancel'})},true);
function setMode(on){
mode=on;
if(on){
if(!css){css=D.createElement('style');css.textContent='html[data-cirqle-commenting],html[data-cirqle-commenting] *{cursor:crosshair!important}'}
if(!css.parentNode)(D.head||R).appendChild(css);
R.setAttribute('data-cirqle-commenting','');
}else R.removeAttribute('data-cirqle-commenting');
}
function ensureBox(){
if(!box){
box=D.createElement('div');
box.setAttribute('data-cirqle-pins','');
box.style.cssText='all:initial;position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;direction:ltr';
}
if(box.parentNode!==R)R.appendChild(box);
}
function draw(){
ensureBox();
while(box.firstChild)box.removeChild(box.firstChild);
for(var i=0;i<pins.length;i++){
var p=pins[i],c=COLORS[p.s]||COLORS.open,el=D.createElement('div');
el.setAttribute('data-n',String(p.n));
el.setAttribute('data-s',p.s);
el.setAttribute('role','button');
el.setAttribute('aria-label',p.s==='draft'?'New comment':'Comment '+p.n);
el.style.cssText='all:initial;position:absolute;display:none;box-sizing:border-box;width:28px;height:28px;margin:-28px 0 0 0;'
+'border-radius:14px 14px 14px 3px;background:'+c[0]+';color:'+c[1]+';border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.4);'
+'font:700 12px/24px system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;text-align:center;cursor:pointer!important;'
+'pointer-events:auto;-webkit-user-select:none;user-select:none;transform-origin:0 100%;direction:ltr;'+(p.s==='done'?'opacity:.8;':'');
el.textContent=p.s==='draft'?'+':String(p.n);
box.appendChild(el);
p.el=el;p.node=undefined;
}
locate(true);
}
function resolve(p){
p.node=null;p.clips=[];
if(!p.a)return;
var n=null;
try{n=D.querySelector(p.a)}catch(e){}
if(!n)return;
p.node=n;
for(var c=n.parentElement;c&&c!==D.body&&c!==R;c=c.parentElement){
var o=getComputedStyle(c);
if(/auto|scroll|hidden|clip/.test(o.overflowX+' '+o.overflowY))p.clips.push(c);
}
}
function locate(all){
var w=docW(),ox=sx(),oy=sy(),width=vw();
for(var i=0;i<pins.length;i++){
var p=pins[i];
if(!p.el)continue;
if(all||p.node===undefined)resolve(p);
var x=null,y=null;
if(p.node){
var r=p.node.getBoundingClientRect();
if(r.width>0||r.height>0){
var cx=r.left+p.ax*r.width,cy=r.top+p.ay*r.height,ok=true;
for(var k=0;k<p.clips.length&&ok;k++){
var q=p.clips[k].getBoundingClientRect();
ok=cx>=q.left-1&&cx<=q.right+1&&cy>=q.top-1&&cy<=q.bottom+1;
}
if(ok){x=cx+ox;y=cy+oy}
}
}else if(Math.abs(width-p.w)<=48){x=p.x*w;y=p.y}
if(x===null){p.el.style.display='none'}
else{p.el.style.left=Math.round(x)+'px';p.el.style.top=Math.round(y)+'px';p.el.style.display='block'}
}
}
function later(all){
if(all)fresh=true;
if(queued||!pins.length)return;
queued=requestAnimationFrame(function(){queued=0;var f=fresh;fresh=false;locate(f)});
}
function soon(){
if(wait||!pins.length)return;
wait=setTimeout(function(){wait=0;later(true)},150);
}
function again(){
while(timers.length)clearTimeout(timers.pop());
[250,1000,2500].forEach(function(ms){timers.push(setTimeout(function(){later(true)},ms))});
}
function num(v,lo,hi){return typeof v==='number'&&v>=lo&&v<=hi}
function clean(p){
if(!p||!num(p.n,0,100000)||!num(p.x,0,1)||!num(p.y,0,1000000)||!num(p.w,1,20000))return null;
var a=typeof p.a==='string'&&p.a.length<=MAXA&&num(p.ax,0,1)&&num(p.ay,0,1)?p.a:null;
return {n:Math.round(p.n),x:p.x,y:p.y,w:p.w,a:a,ax:a?p.ax:0,ay:a?p.ay:0,s:p.s==='done'||p.s==='draft'?p.s:'open'};
}
function show(n){
for(var i=0;i<pins.length;i++){
var el=pins[i].el;
if(pins[i].n!==n||!el||el.style.display==='none')continue;
try{el.scrollIntoView({block:'center',inline:'nearest',behavior:'smooth'})}catch(e){try{el.scrollIntoView()}catch(x){}}
try{el.animate([{transform:'scale(1)'},{transform:'scale(1.7)'},{transform:'scale(1)'}],{duration:650,iterations:2})}catch(e){}
return;
}
}
addEventListener('message',function(e){
if(e.source!==P)return;
var m=e.data;
if(!m||m.cirqle!==IN)return;
if(m.type==='hello'){hello();return}
if(m.type==='show'){show(+m.n);return}
if(m.type!=='state')return;
setMode(!!m.mode);
pins=[];
var list=m.pins&&m.pins.length?m.pins:[];
for(var i=0;i<list.length&&i<400;i++){var p=clean(list[i]);if(p)pins.push(p)}
draw();
again();
});
D.addEventListener('scroll',function(){later(false)},{capture:true,passive:true});
addEventListener('resize',function(){later(true)});
D.addEventListener('load',function(){later(true)},true);
addEventListener('load',function(){later(true)});
try{
var seen=new MutationObserver(function(list){
for(var i=0;i<list.length;i++){var t=list[i].target;if(!box||(t!==box&&!box.contains(t))){soon();return}}
});
seen.observe(R,{childList:true,subtree:true,attributes:true,attributeFilter:['style','class','hidden']});
D.addEventListener('transitionend',soon,true);
}catch(e){}
try{
var sized=new ResizeObserver(soon);
sized.observe(R);
if(D.body)sized.observe(D.body);else D.addEventListener('DOMContentLoaded',function(){if(D.body)sized.observe(D.body)});
}catch(e){}
if(D.readyState==='loading')D.addEventListener('DOMContentLoaded',hello);else hello();
})()
`

const COMPACT = SOURCE.split('\n').map(line => line.trim()).filter(Boolean).join('\n')

/** JSON, made safe to sit inside a script element: no "<" can start a tag or a comment. */
const inScript = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c')

/**
 * The comment layer for a design served under `base` ("/preview/<token>/site/"),
 * as the text of a script element.
 */
export function commentLayerSource(base: string): string {
  return COMPACT
    .replace('__BASE__', () => inScript(base))
    .replace('__IN__', () => inScript(VIEWER_MARK))
    .replace('__OUT__', () => inScript(FRAME_MARK))
    .replace('__MAXA__', () => String(ANCHOR_MAX))
}
