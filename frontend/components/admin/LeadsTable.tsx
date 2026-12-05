'use client';
// The leads table (FLW-ADM-03, matrix ADM-01). TanStack Table v9 owns the column model, sort state and column
// visibility. Rows, paging and sorting are done by the server (manualSorting): a click on a header changes the URL
// (a history entry, so Back works) and the page fetches the new order. Only whitelisted fields can be sorted.
// Rows added or removed are animated by auto-animate, which is switched off under reduced motion. Read only: the
// row menu opens a detail or copies the reference; it writes nothing.
import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {columnVisibilityFeature,createColumnHelper,rowSortingFeature,tableFeatures,useTable,type ColumnVisibilityState,type SortingState} from '@tanstack/react-table';
import {useAutoAnimate} from '@formkit/auto-animate/react';
import {ArrowDown,ArrowUp,ArrowUpDown,Columns3,MoreHorizontal} from 'lucide-react';
import {Empty,go,when,type Ctx} from './frame';
import {quoteAr,statusAr,statuses} from './labels';
import {reducedMotion} from './motion';

export type Lead={reference:string;name:string;organization:string;email:string;status:string;created_at:string;quote_status?:string;source?:string;next_follow_up?:string|null;first_reply_at?:string|null};

// Only these fields may be sorted. Anything else in the URL falls back to the default (newest first).
export const SORTABLE=['created_at','status','quote_status','next_follow_up'] as const;
export const DEFAULT_ORDERING='-created_at';
export function safeOrdering(raw:string|null|undefined):string{
 const desc=!!raw&&raw.startsWith('-'),id=raw?(desc?raw.slice(1):raw):'';
 return (SORTABLE as readonly string[]).includes(id)?(desc?'-':'')+id:DEFAULT_ORDERING;
}
const toSorting=(ordering:string):SortingState=>[{id:ordering.replace(/^-/,''),desc:ordering.startsWith('-')}];

const features=tableFeatures({rowSortingFeature,columnVisibilityFeature});
const helper=createColumnHelper<typeof features,Lead>();
const NO_ROWS:Lead[]=[];

/** The row action menu. It is drawn in a portal on the page body with fixed position, so the scroll box around the
 *  table never cuts it. Keyboard: focus moves to the first item on open, Arrow Up/Down (wrapping), Home, End, Escape
 *  closes and returns focus to the button, Tab closes. */
function RowMenu({label,items}:{label:string;items:{label:string;run:()=>void}[]}){
 const [open,setOpen]=useState(false);
 const [pos,setPos]=useState<{top:number;left:number}|null>(null);
 const btn=useRef<HTMLButtonElement>(null),menu=useRef<HTMLDivElement>(null);
 const close=(back:boolean)=>{setOpen(false);setPos(null);if(back)btn.current?.focus();};
 const place=()=>{
  if(!btn.current||!menu.current)return;
  const b=btn.current.getBoundingClientRect(),w=menu.current.offsetWidth,h=menu.current.offsetHeight;
  const rtl=getComputedStyle(document.documentElement).direction==='rtl';
  const left=Math.max(4,Math.min(window.innerWidth-w-4,rtl?b.left:b.right-w));
  const below=b.bottom+4,top=below+h>window.innerHeight-4?Math.max(4,b.top-4-h):below;
  setPos({top,left});
 };
 useLayoutEffect(()=>{if(open)place();},[open]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{if(pos)menu.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus({preventScroll:true});},[pos===null]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{
  if(!open)return;
  const away=(e:MouseEvent)=>{const n=e.target as Node;if(!menu.current?.contains(n)&&!btn.current?.contains(n))close(false);};
  // The menu follows its button when the page scrolls or the window changes size.
  document.addEventListener('mousedown',away);window.addEventListener('resize',place);window.addEventListener('scroll',place,true);
  return()=>{document.removeEventListener('mousedown',away);window.removeEventListener('resize',place);window.removeEventListener('scroll',place,true);};
 },[open]);// eslint-disable-line react-hooks/exhaustive-deps
 function onKey(e:React.KeyboardEvent){
  const els=Array.from(menu.current?.querySelectorAll<HTMLElement>('[role=menuitem]')||[]);
  const i=els.indexOf(document.activeElement as HTMLElement);
  const to=(n:number)=>{e.preventDefault();els[(n+els.length)%els.length]?.focus();};
  if(e.key==='ArrowDown')to(i+1);
  else if(e.key==='ArrowUp')to(i-1);
  else if(e.key==='Home')to(0);
  else if(e.key==='End')to(els.length-1);
  else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);}
  else if(e.key==='Tab')close(true);// focus goes back to the row button first, then Tab moves on from there (no preventDefault)
 }
 return <>
  <button ref={btn} type="button" className="adm-icon" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={()=>open?close(false):setOpen(true)} onKeyDown={e=>{if(e.key==='ArrowDown'&&!open){e.preventDefault();setOpen(true);}}}><MoreHorizontal size={16} aria-hidden="true"/></button>
  {open&&createPortal(<div ref={menu} className="adm-pop adm-rowmenu" role="menu" tabIndex={-1} aria-label={label} onKeyDown={onKey} style={{position:'fixed',top:pos?.top??0,left:pos?.left??0,insetInlineEnd:'auto',insetBlockStart:'auto',visibility:pos?'visible':'hidden'}}>
   {items.map(it=><button key={it.label} type="button" role="menuitem" className="adm-btn" tabIndex={-1} onClick={()=>{close(true);it.run();}}>{it.label}</button>)}
  </div>,document.body)}
 </>;
}

export default function LeadsTable({ctx,rows,ordering,activeRef}:{ctx:Ctx;rows:Lead[]|undefined;ordering:string;activeRef:string}){
 const {t}=ctx;
 const sorting=useMemo(()=>toSorting(safeOrdering(ordering)),[ordering]);
 const [visibility,setVisibility]=useState<ColumnVisibilityState>({source:false,next_follow_up:false});
 const [cols,setCols]=useState(false);
 const [body,enableAnimation]=useAutoAnimate<HTMLTableSectionElement>({duration:150});
 useEffect(()=>{enableAnimation(!reducedMotion());},[enableAnimation]);
 // Close the row menu or the column list with Escape or a click elsewhere.
 useEffect(()=>{
  if(!cols)return;
  const key=(e:KeyboardEvent)=>{if(e.key==='Escape')setCols(false);};
  const click=(e:MouseEvent)=>{if(!(e.target as HTMLElement).closest('.adm-popwrap'))setCols(false);};
  document.addEventListener('keydown',key);document.addEventListener('mousedown',click);
  return()=>{document.removeEventListener('keydown',key);document.removeEventListener('mousedown',click);};
 },[cols]);

 const columns=useMemo(()=>{
  const L=(en:string,ar:string)=>ctx.lang?ar:en;
  return helper.columns([
   helper.accessor('organization',{id:'organization',header:L('Request','الطلب'),enableSorting:false,enableHiding:false}),
   helper.accessor('created_at',{id:'created_at',header:L('Created','التاريخ')}),
   helper.accessor('status',{id:'status',header:L('Status','الحالة')}),
   helper.accessor('quote_status',{id:'quote_status',header:L('Quote','العرض')}),
   helper.accessor('source',{id:'source',header:L('Source','المصدر'),enableSorting:false}),
   helper.accessor('next_follow_up',{id:'next_follow_up',header:L('Next follow-up','المتابعة القادمة')}),
   helper.display({id:'actions',header:L('Actions','إجراءات'),enableHiding:false}),
  ]);
 },[ctx.lang]);

 const table=useTable({
  features,columns,data:rows??NO_ROWS,
  manualSorting:true,enableSortingRemoval:false,sortDescFirst:false,
  state:{sorting,columnVisibility:visibility},
  onColumnVisibilityChange:setVisibility,
  onSortingChange:u=>{const next=typeof u==='function'?u(sorting):u;const s=next[0];ctx.setParams({ordering:s?safeOrdering((s.desc?'-':'')+s.id):null});},
 });
 const visible=table.getVisibleLeafColumns();

 function cell(columnId:string,r:Lead){
  const c=ctx;
  switch(columnId){
   case 'organization':return <a href={'/admin/leads?ref='+encodeURIComponent(r.reference)} onClick={e=>go(e,c,'/admin/leads?'+new URLSearchParams({...Object.fromEntries(c.search),ref:r.reference}).toString())}><strong>{r.organization||r.name}</strong><small><bdi dir="ltr">{r.reference}</bdi></small></a>;
   case 'created_at':return when(c,r.created_at);
   case 'status':return <span className="adm-pill">{c.lang?statusAr[r.status]||r.status:statuses.find(s=>s[0]===r.status)?.[1]||r.status}</span>;
   case 'quote_status':return r.quote_status?(c.lang?quoteAr[r.quote_status]||r.quote_status:r.quote_status):'—';
   case 'source':return r.source?<bdi dir="ltr">{r.source}</bdi>:'—';
   case 'next_follow_up':return when(c,r.next_follow_up);
   default:return null;
  }
 }
 const openDetail=(r:Lead)=>{ctx.setParams({ref:r.reference},false);};
 const copyRef=(r:Lead)=>{try{void navigator.clipboard?.writeText(r.reference);}catch{/* clipboard not allowed: nothing to do */}};

 return <div>
  <div className="adm-toolbar">
   <div className="adm-popwrap">
    <button type="button" className="adm-btn" aria-haspopup="true" aria-expanded={cols} onClick={()=>setCols(v=>!v)}><Columns3 size={15} aria-hidden="true"/> {t('Columns','الأعمدة')}</button>
    {cols&&<div className="adm-pop" role="group" aria-label={t('Show or hide columns','إظهار الأعمدة أو إخفاؤها')}>
     {table.getAllLeafColumns().filter(c=>c.getCanHide()).map(c=><label key={c.id}><input type="checkbox" checked={c.getIsVisible()} onChange={c.getToggleVisibilityHandler()}/> {String(c.columnDef.header)}</label>)}
    </div>}
   </div>
  </div>
  <div className="adm-tablewrap" role="region" aria-label={t('Requests table','جدول الطلبات')}>
   <table className="adm-table adm-leads"><caption className="adm-sr">{t('Requests','الطلبات')}</caption>
    <thead>{table.getHeaderGroups().map(g=><tr key={g.id}>{g.headers.map(h=>{
     const col=h.column,sorted=col.getIsSorted();
     return <th key={h.id} scope="col" aria-sort={col.getCanSort()?(sorted==='asc'?'ascending':sorted==='desc'?'descending':'none'):undefined}>
      {col.getCanSort()?<button type="button" className="adm-linkbtn" onClick={col.getToggleSortingHandler()}>{String(col.columnDef.header)} {sorted==='asc'?<ArrowUp size={13} aria-hidden="true"/>:sorted==='desc'?<ArrowDown size={13} aria-hidden="true"/>:<ArrowUpDown size={13} aria-hidden="true"/>}</button>:col.id==='actions'?<span className="adm-sr">{String(col.columnDef.header)}</span>:String(col.columnDef.header)}
     </th>;})}</tr>)}</thead>
    <tbody ref={body}>
     {table.getRowModel().rows.length===0?<tr className="adm-emptyrow"><td colSpan={visible.length}><Empty ctx={ctx} title={t('No matching requests.','لا توجد طلبات مطابقة.')}>{t('Change or clear the filters.','غيّر عوامل التصفية أو أزلها.')}</Empty></td></tr>
     :table.getRowModel().rows.map(row=>{const r=row.original;return <tr key={r.reference} className={activeRef===r.reference?'active':''}>
      {row.getVisibleCells().map(c=>c.column.id==='actions'
       ?<td key={c.id} className="adm-actcell"><div className="adm-popwrap">
         <RowMenu label={t('Actions for ','إجراءات ')+r.reference} items={[{label:t('Open detail','فتح التفاصيل'),run:()=>openDetail(r)},{label:t('Copy reference','نسخ الرقم المرجعي'),run:()=>copyRef(r)}]}/>
        </div></td>
       :c.column.id==='organization'?<th key={c.id} scope="row">{cell(c.column.id,r)}</th>
       :<td key={c.id}>{cell(c.column.id,r)}</td>)}
     </tr>;})}
    </tbody>
   </table>
  </div>
 </div>;
}
