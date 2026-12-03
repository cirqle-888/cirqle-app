/**
 * Design previews — a booklet: a PDF or a set of pictures shown as pages that
 * turn, for menus, brochures, A4 documents and the like.
 *
 * A booklet is not a new kind of thing on the server. In the staff member's
 * browser each page becomes a JPEG, and the pages are packed with the small
 * page-turning page written here into an ordinary design zip. From there it
 * is a design like any other: the same checks, the same sandbox, the same
 * link, versions and comments. Nothing here is trusted by the server; the zip
 * goes through planSite() like one made by hand.
 *
 * No browser API and no import here: the builder, the panel and the tests share it.
 */

export const BOOKLET_MAX_PAGES = 150
/** The longer side of a page picture, in pixels. Sharp on a phone held close, small enough to load. */
export const BOOKLET_PAGE_EDGE = 2000
export const BOOKLET_JPEG_QUALITY = 0.86
/** A PDF this large is not read in the browser at all. */
export const BOOKLET_MAX_PDF_BYTES = 150 * 1024 * 1024

const IMAGE_NAME = /\.(jpe?g|png|webp|gif|avif)$/i

export type BookletSource =
  | { kind: 'zip' }
  | { kind: 'pdf' }
  | { kind: 'images'; order: number[] }
  | { kind: 'bad'; error: string }

const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/** What a set of picked files is: a design zip, one PDF, or pictures (given back in page order, by name). */
export function bookletSource(files: { name: string; size: number }[]): BookletSource {
  if (files.length === 0) return { kind: 'bad', error: 'Choose a file.' }
  const zips = files.filter(f => /\.zip$/i.test(f.name))
  const pdfs = files.filter(f => /\.pdf$/i.test(f.name))
  const images = files.filter(f => IMAGE_NAME.test(f.name))
  if (zips.length + pdfs.length + images.length < files.length) {
    return { kind: 'bad', error: 'Choose a design .zip, a PDF, or pictures (JPG, PNG, WebP).' }
  }
  if (zips.length === 1 && files.length === 1) return { kind: 'zip' }
  if (pdfs.length === 1 && files.length === 1) {
    if (pdfs[0].size > BOOKLET_MAX_PDF_BYTES) return { kind: 'bad', error: 'That PDF is too large to turn into pages here. Export a smaller one.' }
    return { kind: 'pdf' }
  }
  if (images.length === files.length) {
    if (images.length > BOOKLET_MAX_PAGES) return { kind: 'bad', error: `Choose up to ${BOOKLET_MAX_PAGES} pictures.` }
    const order = files.map((_, i) => i).sort((a, b) => natural.compare(files[a].name, files[b].name))
    return { kind: 'images', order }
  }
  return { kind: 'bad', error: 'Choose one design .zip, or one PDF, or only pictures. They cannot be mixed.' }
}

/** Where page 1, 2, 3 … lives inside the zip. */
export const bookletPagePath = (index: number) => `pages/${String(index + 1).padStart(3, '0')}.jpg`

/** The size a page of w × h is drawn at: the longer side brought down to the limit, never up. */
export function bookletPageSize(width: number, height: number, edge = BOOKLET_PAGE_EDGE): { width: number; height: number } {
  const w = Math.max(1, width), h = Math.max(1, height)
  const scale = Math.min(1, edge / Math.max(w, h))
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) }
}

const esc = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

const CSS = `
html,body{height:100%;margin:0;overflow:hidden;background:#1d2129;color:#fff;font:14px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent}
#stage{position:absolute;left:0;right:0;top:0;bottom:52px;display:flex;align-items:center;justify-content:center;perspective:2600px;touch-action:pan-y}
#book{position:relative;transform-style:preserve-3d}
#book.anim{transition:transform .7s ease}
.pg{position:absolute;top:0;left:0;width:100%;height:100%;display:none;overflow:hidden;background:#fff;-webkit-backface-visibility:hidden;backface-visibility:hidden;box-shadow:0 12px 44px rgba(0,0,0,.5);transform-origin:0 50%}
.pg img{display:block;width:100%;height:100%;object-fit:contain;-webkit-user-drag:none}
.pg:after{content:"";position:absolute;top:0;bottom:0;left:0;right:0;pointer-events:none}
.dbl .pg{width:50%}
.dbl .pg:nth-child(odd){left:50%;transform-origin:0 50%}
.dbl .pg:nth-child(even){left:0;transform-origin:100% 50%}
.dbl .pg:nth-child(odd):after{background:linear-gradient(90deg,rgba(0,0,0,.2),rgba(0,0,0,0) 9%)}
.dbl .pg:nth-child(even):after{background:linear-gradient(270deg,rgba(0,0,0,.2),rgba(0,0,0,0) 9%)}
.anim .pg{transition:transform .7s cubic-bezier(.32,.08,.3,1),opacity .55s ease}
#bar{position:absolute;left:0;right:0;bottom:0;height:52px;display:flex;align-items:center;justify-content:center;gap:14px;background:#151921;border-top:1px solid rgba(255,255,255,.08)}
#bar button{width:40px;height:36px;border:1px solid rgba(255,255,255,.16);border-radius:9px;background:transparent;color:#fff;font-size:20px;line-height:1;cursor:pointer}
#bar button:disabled{opacity:.3;cursor:default}
#count{min-width:92px;text-align:center;color:rgba(255,255,255,.75);font-variant-numeric:tabular-nums}
@media (prefers-reduced-motion:reduce){#book.anim,.anim .pg{transition-duration:.01s}}
`.trim()

// The page-turning script. Plain ES5, no library. P is [[width, height], …].
const SCRIPT = String.raw`
(function(){
var n=P.length,stage=document.getElementById('stage'),book=document.getElementById('book');
var pgs=[].slice.call(book.children),ratio=P[0][0]/P[0][1];
var dbl=false,cur=0,page=0,timer=0,swiped=false;
var prev=document.getElementById('prev'),next=document.getElementById('next'),count=document.getElementById('count');
function maxCur(){return Math.floor(n/2)}
function shown(){
  if(!dbl)return [page];
  var s=[];if(cur>0)s.push(2*cur-1);if(2*cur<n)s.push(2*cur);return s;
}
function load(i){
  for(var k=i-2;k<=i+4;k++){if(k<0||k>=n)continue;var im=pgs[k].firstChild;if(!im.getAttribute('src'))im.src=im.getAttribute('data-src')}
}
function place(){
  for(var i=0;i<n;i++){
    var s=pgs[i].style,k=i>>1;
    if(dbl){
      s.opacity='1';
      if(i%2===0){var t=k<cur;s.transform=t?'rotateY(-180deg)':'none';s.zIndex=t?k:n-k}
      else{var u=k<cur;s.transform=u?'none':'rotateY(180deg)';s.zIndex=u?k:n-k}
    }else{
      var gone=i<page;s.transform=gone?'rotateY(-100deg)':'none';s.opacity=gone?'0':'1';s.zIndex=n-i;
    }
  }
  var shift='none';
  if(dbl){if(cur===0)shift='translateX(-25%)';else if(2*cur>=n)shift='translateX(25%)'}
  book.style.transform=shift;
  var first=dbl?(cur===0?1:2*cur):page+1,last=dbl&&cur>0&&2*cur<n?2*cur+1:first;
  count.textContent=(first===last?first:first+'–'+last)+' / '+n;
  prev.disabled=dbl?cur===0:page===0;next.disabled=dbl?cur>=maxCur():page>=n-1;
  load(first-1);
}
function only(list){for(var i=0;i<n;i++)pgs[i].style.display=list.indexOf(i)<0?'none':'block'}
function settle(){timer=0;book.className=dbl?'dbl':'sgl';only(shown())}
function go(d){
  var before=shown();
  if(dbl){var c=Math.max(0,Math.min(maxCur(),cur+d));if(c===cur)return;var moving=d>0?[2*cur,2*cur+1]:[2*c,2*c+1];cur=c}
  else{var p=Math.max(0,Math.min(n-1,page+d));if(p===page)return;var moving=[d>0?page:p];page=p}
  if(timer){clearTimeout(timer)}
  only(before.concat(shown(),moving));
  void book.offsetWidth;
  book.className=(dbl?'dbl':'sgl')+' anim';
  place();
  for(var i=0;i<moving.length;i++)if(pgs[moving[i]])pgs[moving[i]].style.zIndex=2*n;
  timer=setTimeout(settle,760);
}
function layout(){
  var W=stage.clientWidth-24,H=stage.clientHeight-24;
  if(W<10||H<10)return;
  var want=n>1&&W>=700&&W/H>ratio*1.2;
  if(want!==dbl){if(want)cur=Math.ceil(page/2);else page=Math.max(0,Math.min(n-1,2*cur-1));dbl=want}
  var pw=Math.min(dbl?W/2:W,H*ratio),ph=pw/ratio;
  book.style.width=Math.floor(dbl?2*pw:pw)+'px';book.style.height=Math.floor(ph)+'px';
  if(timer){clearTimeout(timer);timer=0}
  book.className=dbl?'dbl':'sgl';place();only(shown());
}
prev.onclick=function(){go(-1)};next.onclick=function(){go(1)};
stage.addEventListener('click',function(e){
  if(swiped){swiped=false;return}
  var r=book.getBoundingClientRect(),mid=dbl?stage.clientWidth/2:r.left+r.width/2;
  go(e.clientX>=mid?1:-1);
});
var x0=null;
stage.addEventListener('pointerdown',function(e){x0=e.clientX;swiped=false});
stage.addEventListener('pointerup',function(e){
  if(x0===null)return;var dx=e.clientX-x0;x0=null;
  if(Math.abs(dx)>40){swiped=true;go(dx<0?1:-1);setTimeout(function(){swiped=false},350)}
});
stage.addEventListener('pointercancel',function(){x0=null});
document.addEventListener('keydown',function(e){
  var k=e.key;
  if(k==='ArrowRight'||k==='PageDown'||k===' '){e.preventDefault();go(1)}
  else if(k==='ArrowLeft'||k==='PageUp'){e.preventDefault();go(-1)}
  else if(k==='Home'){go(-n)}else if(k==='End'){go(n)}
});
window.addEventListener('resize',layout);
layout();
})();
`.trim().split('\n').map(line => line.trim()).join('\n')

export interface BookletPage { width: number; height: number }

/**
 * The page a booklet opens on: every page as a picture, and the script that
 * turns them. Two pages side by side on a wide screen, opening from a closed
 * cover; one page at a time on a phone. Each picture has an id, so a comment
 * pinned on a page stays on that page.
 */
export function bookletHtml(input: { title: string; pages: BookletPage[] }): string {
  const pages = input.pages.slice(0, BOOKLET_MAX_PAGES)
  if (pages.length === 0) throw new Error('A booklet needs at least one page.')
  const title = esc(input.title.trim().slice(0, 120) || 'Preview')
  const sizes = JSON.stringify(pages.map(p => [Math.round(p.width) || 1, Math.round(p.height) || 1]))
  const leaves = pages.map((_, i) =>
    `<div class="pg" id="page-${i + 1}"><img id="p-${i + 1}" data-src="${bookletPagePath(i)}" alt="Page ${i + 1}" draggable="false" decoding="async"></div>`).join('')
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    `<title>${title}</title>`,
    `<style>${CSS}</style></head>`,
    `<body><main id="stage"><div id="book" class="sgl">${leaves}</div></main>`,
    '<nav id="bar" aria-label="Pages"><button id="prev" type="button" aria-label="Previous page">&#8249;</button>'
      + '<span id="count" aria-live="polite"></span><button id="next" type="button" aria-label="Next page">&#8250;</button></nav>',
    `<script>var P=${sizes};\n${SCRIPT}</script>`,
    '</body></html>',
  ].join('\n')
}
