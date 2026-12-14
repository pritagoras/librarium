import type { Book } from '../types';
import { getAISettingsForTask, requestGeminiFeature, getPrivateGeminiKey, openAISettingsGuide } from './ai-settings';

type Mark = { id: string; type: 'highlight' | 'circle' | 'arrow' | 'note'; x: number; y: number; w: number; h: number; text?: string; color: string };
type Page = { id: string; bookId: string; number: number; image: string; originalImage?: string; rotation?: number; transcription: string; marks: Mark[]; updatedAt: string };

const DB_NAME = 'librarium_workshop_v1';
const STORE = 'pages';
const PALETTE = ['#f2d66d', '#f3a6a6', '#b9a6e8', '#9fc9e8', '#a8d5ad', '#f0b77e', '#e9a9d0'];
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
function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(file); });
}
function rotatedImage(dataUrl: string, degrees: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const quarterTurn = Math.abs(degrees % 180) === 90;
      const canvas = document.createElement('canvas');
      canvas.width = quarterTurn ? img.naturalHeight : img.naturalWidth;
      canvas.height = quarterTurn ? img.naturalWidth : img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) { reject(Error('No se pudo preparar la imagen.')); return; }
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(degrees * Math.PI / 180);
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
      resolve(canvas.toDataURL('image/jpeg', .94));
    };
    img.onerror = () => reject(Error('No se pudo leer la imagen.'));
    img.src = dataUrl;
  });
}
function imagePayload(dataUrl: string) {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) throw Error('Formato de imagen no compatible.');
  return { mimeType: match[1], data: match[2] };
}

export async function initWorkshop(root: HTMLElement, book: Book): Promise<void> {
  let pages = await getPages(book.id);
  let active = pages[0] || null;
  let tool: Mark['type'] = 'highlight';
  let selectedColor = PALETTE[0];
  let drawing: {x:number;y:number}|null = null;
  let busy = false;
  root.innerHTML = `
    <section class="workshop">
      <header class="workshop-head"><div><p class="eyebrow">CUADERNO VISUAL</p><h2>Taller de lectura</h2><p class="muted">Fotografiá, transcribí y trabajá tus páginas.</p></div><label class="workshop-upload">＋ Elegir imagen<input id="workshopFile" type="file" accept="image/*" hidden></label></header>
      <div class="workshop-layout">
        <aside class="workshop-pages"><h3>Páginas</h3><div id="workshopPageList"></div></aside>
        <section class="workshop-editor">
          <div class="workshop-toolbar">
            <label>Página <input id="workshopNumber" type="number" min="1" value="1"></label>
            <button type="button" data-tool="highlight" class="active">Resaltar</button><button type="button" data-tool="circle">Círculo</button><button type="button" data-tool="arrow">Flecha</button><button type="button" data-tool="note">Nota</button>
            <button type="button" id="workshopRotate" class="secondary" title="Girar 90 grados">↻ Girar</button>
            <button type="button" id="workshopDeleteMark" class="secondary">Deshacer marca</button>
          </div>
          <div class="workshop-color-row"><span>Color de marca</span><div id="workshopColors" class="workshop-colors"></div><label class="workshop-custom-color" title="Elegir otro color">＋<input id="workshopCustomColor" type="color" value="#f2d66d"></label></div>
          <div class="workshop-canvas-wrap" id="workshopCanvasWrap"><div class="workshop-empty">Elegí una imagen de tu galería para comenzar.</div></div>
          <div class="workshop-ocr-row"><button type="button" class="primary" id="workshopOCR">✦ Reconocer texto con Gemini</button><span class="muted">La transcripción se puede corregir antes de guardarla.</span></div>
          <label class="workshop-transcription-label">Transcripción editable<textarea id="workshopTranscription" rows="10" placeholder="El texto reconocido aparecerá acá. También podés editarlo manualmente..."></textarea></label>
          <div class="workshop-actions"><button type="button" class="primary" id="workshopSave">Guardar página</button><span id="workshopStatus" class="muted" role="status"></span></div>
        </section>
      </div>
    </section>`;

  const list = root.querySelector<HTMLDivElement>('#workshopPageList')!;
  const wrap = root.querySelector<HTMLDivElement>('#workshopCanvasWrap')!;
  const number = root.querySelector<HTMLInputElement>('#workshopNumber')!;
  const transcription = root.querySelector<HTMLTextAreaElement>('#workshopTranscription')!;
  const status = root.querySelector<HTMLSpanElement>('#workshopStatus')!;
  const ocrButton = root.querySelector<HTMLButtonElement>('#workshopOCR')!;
  const setStatus = (message: string) => { status.textContent = message; };
  const renderColors = () => {
    root.querySelector<HTMLDivElement>('#workshopColors')!.innerHTML = PALETTE.map(color => `<button type="button" class="workshop-color-swatch ${selectedColor===color?'active':''}" data-color="${color}" style="--swatch:${color}" aria-label="Color ${color}" aria-pressed="${selectedColor===color}"></button>`).join('');
    root.querySelectorAll<HTMLButtonElement>('[data-color]').forEach(button => button.addEventListener('click', () => { selectedColor=button.dataset.color!; renderColors(); }));
  };
  const renderList = () => {
    list.innerHTML = pages.length ? pages.map(page => `<button type="button" class="workshop-page-choice ${active?.id===page.id?'active':''}" data-page-id="${escapeHTML(page.id)}">Página ${page.number}<small>${page.marks.length} marcas</small></button>`).join('') : '<p class="muted">Todavía no hay páginas.</p>';
    list.querySelectorAll<HTMLButtonElement>('[data-page-id]').forEach(button => button.addEventListener('click', () => {
      const next = pages.find(page => page.id === button.dataset.pageId);
      if (next) { active = next; renderActive(); renderList(); }
    }));
  };
  const renderActive = () => {
    if (!active) { wrap.innerHTML = '<div class="workshop-empty">Elegí una imagen de tu galería para comenzar.</div>'; number.value='1'; transcription.value=''; return; }
    number.value = String(active.number);
    transcription.value = active.transcription;
    const rotation = ((active.rotation || 0) % 360 + 360) % 360;
    wrap.innerHTML = `<div class="workshop-photo-stage ${rotation===90||rotation===270?'rotated':''}" style="--page-rotation:${rotation}deg"><img src="${active.image}" alt="Página fotografiada"><svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-label="Capa de anotaciones">${active.marks.map(mark => {
      if (mark.type==='highlight') return `<rect x="${mark.x}" y="${mark.y}" width="${mark.w}" height="${mark.h}" rx="5" fill="${mark.color}" opacity=".38"/>`;
      if (mark.type==='circle') return `<ellipse cx="${mark.x+mark.w/2}" cy="${mark.y+mark.h/2}" rx="${Math.abs(mark.w)/2}" ry="${Math.abs(mark.h)/2}" fill="none" stroke="${mark.color}" stroke-width="8"/>`;
      if (mark.type==='arrow') return `<path d="M ${mark.x} ${mark.y} L ${mark.x+mark.w} ${mark.y+mark.h} l -25 -4 m 25 4 l -5 -25" fill="none" stroke="${mark.color}" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`;
      return `<g><circle cx="${mark.x}" cy="${mark.y}" r="25" fill="${mark.color}"/><text x="${mark.x+35}" y="${mark.y+10}" font-size="34" fill="${mark.color}">${escapeHTML(mark.text||'Nota')}</text></g>`;
    }).join('')}</svg></div>`;
    const svg = wrap.querySelector<SVGSVGElement>('svg')!;
    svg.addEventListener('pointerdown', event => {
      if (!active || busy) return;
      const rect = svg.getBoundingClientRect();
      drawing = {x:(event.clientX-rect.left)/rect.width*1000,y:(event.clientY-rect.top)/rect.height*1000};
      svg.setPointerCapture(event.pointerId);
    });
    svg.addEventListener('pointerup', event => {
      if (!active || !drawing) return;
      const rect = svg.getBoundingClientRect();
      const x=(event.clientX-rect.left)/rect.width*1000, y=(event.clientY-rect.top)/rect.height*1000;
      const dx=x-drawing.x, dy=y-drawing.y;
      const mark: Mark = {id:uid(),type:tool,x:drawing.x,y:drawing.y,w:dx||35,h:dy||25,color:selectedColor};
      if (tool==='note') mark.text=window.prompt('Texto de la nota:') || '';
      if (tool==='note' && !mark.text) { drawing=null; return; }
      active.marks.push(mark); drawing=null; renderActive(); renderList();
    });
  };

  root.querySelector<HTMLInputElement>('#workshopFile')!.addEventListener('change', async event => {
    const input=event.currentTarget as HTMLInputElement;
    const file=input.files?.[0]; if (!file) return;
    if (!file.type.startsWith('image/')) { setStatus('Seleccioná una imagen válida.'); return; }
    if (file.size>20*1024*1024) { setStatus('La imagen supera el límite de 20 MB.'); input.value=''; return; }
    try {
      const image=await readFile(file);
      const page:Page={id:uid(),bookId:book.id,number:Math.max(0,...pages.map(p=>p.number))+1,image,rotation:0,transcription:'',marks:[],updatedAt:new Date().toISOString()};
      await savePage(page); pages.push(page); active=page; renderActive(); renderList(); setStatus('Imagen incorporada.'); input.value='';
    } catch { setStatus('No se pudo cargar la imagen.'); }
  });
  root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach(button=>button.addEventListener('click',()=>{
    tool=button.dataset.tool as Mark['type'];
    root.querySelectorAll('[data-tool]').forEach(item=>item.classList.toggle('active',item===button));
  }));
  root.querySelector<HTMLButtonElement>('#workshopRotate')!.addEventListener('click',async()=>{
    if (!active) { setStatus('Primero elegí una página.'); return; }
    try { active.originalImage ||= active.image; active.rotation=((active.rotation||0)+90)%360; active.image=await rotatedImage(active.originalImage,active.rotation); active.marks=active.marks.map(mark=>({...mark,x:1000-(mark.y+mark.h),y:mark.x,w:mark.h,h:mark.w})); active.updatedAt=new Date().toISOString(); await savePage(active); renderActive(); setStatus('Imagen girada. El archivo original se conserva en la página.'); }
    catch { setStatus('No se pudo girar la imagen.'); }
  });
  root.querySelector<HTMLButtonElement>('#workshopDeleteMark')!.addEventListener('click',()=>{
    if (!active?.marks.length) return;
    active.marks.pop(); renderActive(); renderList();
  });
  root.querySelector<HTMLInputElement>('#workshopCustomColor')!.addEventListener('input',event=>{selectedColor=(event.currentTarget as HTMLInputElement).value;renderColors();});
  number.addEventListener('change',()=>{if(active) active.number=Math.max(1,Number(number.value)||1);});
  transcription.addEventListener('input',()=>{if(active) active.transcription=transcription.value;});
  ocrButton.addEventListener('click',async()=>{
    if (!active || busy) { if (!active) setStatus('Primero incorporá una página.'); return; }
    if (!getPrivateGeminiKey()) { setStatus('Configurá tu API key personal de Gemini en Ajustes de IA.'); openAISettingsGuide(); return; }
    busy=true; ocrButton.disabled=true; ocrButton.textContent='Gemini está leyendo la página…'; setStatus('Enviando la imagen a Gemini para reconocer el texto.');
    try {
      const image=active.image;
      const payload=imagePayload(image);
      const settings=getAISettingsForTask('image');
      const response=await requestGeminiFeature('transcribe',{...payload,model:settings.model,thinking:settings.thinking});
      const result=await response.json();
      if (!response.ok) throw Error(result.error || `Error HTTP ${response.status}`);
      transcription.value=String(result.text || '');
      active.transcription=transcription.value;
      setStatus(`Texto reconocido con ${result.model || 'Gemini'}. Revisalo y corregí lo que haga falta.`);
    } catch(error:any) { setStatus(error?.message || 'No se pudo reconocer el texto.'); }
    finally { busy=false; ocrButton.disabled=false; ocrButton.textContent='✦ Reconocer texto con Gemini'; }
  });
  root.querySelector<HTMLButtonElement>('#workshopSave')!.addEventListener('click',async()=>{
    if(!active){setStatus('Primero incorporá una página.');return;}
    active.number=Math.max(1,Number(number.value)||1); active.transcription=transcription.value; active.updatedAt=new Date().toISOString();
    try { await savePage(active); renderList(); setStatus('Página guardada en este dispositivo.'); }
    catch { setStatus('No se pudo guardar. Puede faltar espacio de almacenamiento.'); }
  });
  renderColors(); renderList(); renderActive();
}
