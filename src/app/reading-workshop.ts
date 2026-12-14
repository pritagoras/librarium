import type { Book } from '../types';

type Mark = { id: string; type: 'highlight' | 'circle' | 'arrow' | 'note'; x: number; y: number; w: number; h: number; text?: string; color: string };
type Page = { id: string; bookId: string; number: number; image: string; transcription: string; marks: Mark[]; updatedAt: string };

const DB_NAME = 'librarium_workshop_v1';
const STORE = 'pages';
let dbPromise: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' }); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}
async function getPages(bookId: string): Promise<Page[]> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = database.transaction(STORE).objectStore(STORE).getAll();
    request.onsuccess = () => resolve((request.result as Page[]).filter(page => page.bookId === bookId).sort((a,b) => a.number-b.number));
    request.onerror = () => reject(request.error);
  });
}
async function savePage(page: Page): Promise<void> {
  const database = await db();
  await new Promise<void>((resolve, reject) => {
    const request = database.transaction(STORE, 'readwrite').objectStore(STORE).put(page);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}
const uid = () => crypto.randomUUID?.() || `page-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const escapeHTML = (value: string) => value.replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char] || char));

export async function initWorkshop(root: HTMLElement, book: Book): Promise<void> {
  let pages = await getPages(book.id);
  let active = pages[0] || null;
  let tool: Mark['type'] = 'highlight';
  let drawing: {x:number;y:number}|null = null;
  root.innerHTML = `
    <section class="workshop">
      <header class="workshop-head"><div><p class="eyebrow">CUADERNO VISUAL</p><h2>Taller de lectura</h2><p class="muted">Fotografiá, transcribí y trabajá tus páginas.</p></div><label class="workshop-upload">＋ Incorporar página<input id="workshopFile" type="file" accept="image/*" capture="environment" hidden></label></header>
      <div class="workshop-layout">
        <aside class="workshop-pages"><h3>Páginas</h3><div id="workshopPageList"></div></aside>
        <section class="workshop-editor">
          <div class="workshop-toolbar">
            <label>Página <input id="workshopNumber" type="number" min="1" value="1"></label>
            <button type="button" data-tool="highlight" class="active">Resaltar</button><button type="button" data-tool="circle">Círculo</button><button type="button" data-tool="arrow">Flecha</button><button type="button" data-tool="note">Nota</button>
            <button type="button" id="workshopDeleteMark" class="secondary">Quitar última marca</button>
          </div>
          <div class="workshop-canvas-wrap" id="workshopCanvasWrap"><div class="workshop-empty">Incorporá una fotografía para comenzar.</div></div>
          <label class="workshop-transcription-label">Transcripción editable<textarea id="workshopTranscription" rows="8" placeholder="Podés transcribir o pegar acá el texto de la página..."></textarea></label>
          <div class="workshop-actions"><button type="button" class="primary" id="workshopSave">Guardar página</button><span id="workshopStatus" class="muted" role="status"></span></div>
        </section>
      </div>
    </section>`;

  const list = root.querySelector<HTMLDivElement>('#workshopPageList')!;
  const wrap = root.querySelector<HTMLDivElement>('#workshopCanvasWrap')!;
  const number = root.querySelector<HTMLInputElement>('#workshopNumber')!;
  const transcription = root.querySelector<HTMLTextAreaElement>('#workshopTranscription')!;
  const status = root.querySelector<HTMLSpanElement>('#workshopStatus')!;
  const renderList = () => {
    list.innerHTML = pages.length ? pages.map(page => `<button type="button" class="workshop-page-choice ${active?.id===page.id?'active':''}" data-page-id="${escapeHTML(page.id)}">Página ${page.number}<small>${page.marks.length} marcas</small></button>`).join('') : '<p class="muted">Todavía no hay páginas.</p>';
    list.querySelectorAll<HTMLButtonElement>('[data-page-id]').forEach(button => button.addEventListener('click', () => {
      const next = pages.find(page => page.id === button.dataset.pageId);
      if (next) { active = next; renderActive(); renderList(); }
    }));
  };
  const renderActive = () => {
    if (!active) { wrap.innerHTML = '<div class="workshop-empty">Incorporá una fotografía para comenzar.</div>'; number.value='1'; transcription.value=''; return; }
    number.value = String(active.number);
    transcription.value = active.transcription;
    wrap.innerHTML = `<div class="workshop-photo-stage"><img src="${active.image}" alt="Página fotografiada"><svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-label="Capa de anotaciones">${active.marks.map(mark => {
      if (mark.type==='highlight') return `<rect x="${mark.x}" y="${mark.y}" width="${mark.w}" height="${mark.h}" rx="5" fill="${mark.color}" opacity=".35"/>`;
      if (mark.type==='circle') return `<ellipse cx="${mark.x+mark.w/2}" cy="${mark.y+mark.h/2}" rx="${Math.abs(mark.w)/2}" ry="${Math.abs(mark.h)/2}" fill="none" stroke="${mark.color}" stroke-width="8"/>`;
      if (mark.type==='arrow') return `<path d="M ${mark.x} ${mark.y} L ${mark.x+mark.w} ${mark.y+mark.h} l -25 -4 m 25 4 l -5 -25" fill="none" stroke="${mark.color}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`;
      return `<g><circle cx="${mark.x}" cy="${mark.y}" r="25" fill="${mark.color}"/><text x="${mark.x+35}" y="${mark.y+10}" font-size="34" fill="${mark.color}">${escapeHTML(mark.text||'Nota')}</text></g>`;
    }).join('')}</svg></div>`;
    const svg = wrap.querySelector<SVGSVGElement>('svg')!;
    svg.addEventListener('pointerdown', event => {
      if (!active) return;
      const rect = svg.getBoundingClientRect();
      const x = (event.clientX-rect.left)/rect.width*1000;
      const y = (event.clientY-rect.top)/rect.height*1000;
      drawing = {x,y};
      svg.setPointerCapture(event.pointerId);
    });
    svg.addEventListener('pointerup', event => {
      if (!active || !drawing) return;
      const rect = svg.getBoundingClientRect();
      const x = (event.clientX-rect.left)/rect.width*1000;
      const y = (event.clientY-rect.top)/rect.height*1000;
      const dx=x-drawing.x, dy=y-drawing.y;
      const colors: Record<Mark['type'],string> = {highlight:'#f2d66d',circle:'#729b78',arrow:'#bd765e',note:'#6e83a8'};
      const mark: Mark = {id:uid(),type:tool,x:drawing.x,y:drawing.y,w:dx||35,h:dy||25,color:colors[tool]};
      if (tool==='note') mark.text=window.prompt('Texto de la nota:') || '';
      if (tool==='note' && !mark.text) { drawing=null; return; }
      active.marks.push(mark); drawing=null; renderActive(); renderList();
    });
  };

  root.querySelector<HTMLInputElement>('#workshopFile')!.addEventListener('change', async event => {
    const file=(event.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { status.textContent='Seleccioná una imagen válida.'; return; }
    if (file.size>15*1024*1024) { status.textContent='La imagen supera el límite de 15 MB.'; return; }
    const reader=new FileReader();
    reader.onload=async()=> {
      const page:Page={id:uid(),bookId:book.id,number:Math.max(0,...pages.map(p=>p.number))+1,image:String(reader.result),transcription:'',marks:[],updatedAt:new Date().toISOString()};
      pages.push(page); active=page; await savePage(page); renderActive(); renderList(); status.textContent='Página incorporada.';
    };
    reader.readAsDataURL(file);
  });
  root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach(button=>button.addEventListener('click',()=>{
    tool=button.dataset.tool as Mark['type'];
    root.querySelectorAll('[data-tool]').forEach(item=>item.classList.toggle('active',item===button));
  }));
  root.querySelector<HTMLButtonElement>('#workshopDeleteMark')!.addEventListener('click',()=>{
    if (!active?.marks.length) return;
    active.marks.pop(); renderActive(); renderList();
  });
  number.addEventListener('change',()=>{if(active) active.number=Math.max(1,Number(number.value)||1);});
  transcription.addEventListener('input',()=>{if(active) active.transcription=transcription.value;});
  root.querySelector<HTMLButtonElement>('#workshopSave')!.addEventListener('click',async()=>{
    if(!active){status.textContent='Primero incorporá una página.';return;}
    active.number=Math.max(1,Number(number.value)||1); active.transcription=transcription.value; active.updatedAt=new Date().toISOString();
    await savePage(active); renderList(); status.textContent='Página guardada en este dispositivo.';
  });
  renderList(); renderActive();
}
