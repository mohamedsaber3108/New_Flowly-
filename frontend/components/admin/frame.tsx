'use client';
// One page frame for every admin section: title, breadcrumbs, actions, and the states every screen needs
// (loading skeleton, empty, error with retry and request id, forbidden, stale). A failed query never shows 0 (ADM-06).
import React,{useCallback,useEffect,useId,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {Authed} from './session';

export type Api<T>={state:'loading'|'ok'|'error'|'forbidden';data?:T;message?:string;requestId?:string;fetchedAt?:number;refreshFailed?:boolean;status?:number};
export type Ctx={lang:number;t:(en:string,ar:string)=>string;num:(n:number)=>string;navigate:(href:string,replace?:boolean)=>void;authed:Authed;search:URLSearchParams;setParams:(changes:Record<string,string|null>,resetPage?:boolean)=>void;role:string};
const REQUEST_ID='X-Request-ID';
export const when=(ctx:Ctx,iso:string|null|undefined)=>iso?new Date(iso).toLocaleString(ctx.lang?'ar-EG':'en-GB',{timeZone:'Africa/Cairo'}):'—';

/** GET a JSON route of the staff API. Data is the envelope's `data`. Keeps the last good data when a refresh fails. */
export function useApi<T>(authed:Authed,url:string|null,t:(en:string,ar:string)=>string,fallback?:(r:Response)=>Promise<T|null>):[Api<T>,()=>void]{
 const [api,setApi]=useState<Api<T>>({state:'loading'});
 const [tick,setTick]=useState(0);
 const seq=useRef(0),last=useRef<string|null>(null);
 useEffect(()=>{
  if(!url)return;
  const mine=++seq.current;
  // A new address (another filter or page) never shows the old rows: clear them and show the skeleton.
  // A retry of the same address keeps the last data on screen (marked stale if the refresh fails).
  const changed=last.current!==url;last.current=url;
  setApi(a=>changed?{state:'loading'}:{...a,state:a.data?a.state:'loading',refreshFailed:false});
  (async()=>{
   try{
    const r=await authed(url);
    if(mine!==seq.current)return;
    const requestId=r.headers.get(REQUEST_ID)||undefined;
    if(r.status===403){setApi({state:'forbidden',requestId,status:403});return;}
    // Every await below is followed by a check: an older answer that arrives late is dropped, never shown.
    if(r.ok){const d=await r.json() as {data?:T};if(mine!==seq.current)return;setApi({state:'ok',data:(d.data===undefined?d:d.data) as T,fetchedAt:Date.now(),requestId});return;}
    if(fallback&&(r.status===404||r.status===405)){const f=await fallback(r);if(f!==null&&mine===seq.current){setApi({state:'ok',data:f,fetchedAt:Date.now(),requestId});return;}}
    let message='';try{const e=await r.json() as {message?:string};message=e.message||'';}catch{/* not JSON */}
    if(mine!==seq.current)return;
    setApi(a=>({state:a.data?'ok':'error',data:a.data,fetchedAt:a.fetchedAt,refreshFailed:!!a.data,message:message||t('The server could not answer.','تعذّر على الخادم الرد.'),requestId,status:r.status}));
   }catch{
    if(mine===seq.current)setApi(a=>({state:a.data?'ok':'error',data:a.data,fetchedAt:a.fetchedAt,refreshFailed:!!a.data,message:t('No connection to the server.','لا يوجد اتصال بالخادم.')}));
   }
  })();
 },[url,tick]);// eslint-disable-line react-hooks/exhaustive-deps
 return [api,useCallback(()=>setTick(n=>n+1),[])];
}

/** One page (or one card) that fails to draw never takes the shell down: it shows an error state with a retry. */
export class Boundary extends React.Component<{ctx:Ctx;children:React.ReactNode;compact?:boolean;resetKey?:unknown},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 // New data (a different resetKey, for example after a retry) gives the content another try.
 componentDidUpdate(prev:{resetKey?:unknown}){if(this.state.failed&&prev.resetKey!==this.props.resetKey)this.setState({failed:false});}
 componentDidCatch(e:Error){console.warn('Admin section failed to draw:',e.name);}
 render(){
  if(!this.state.failed)return this.props.children;
  const {t}=this.props.ctx;
  if(this.props.compact)return <p className="adm-fail" role="alert">{t('This number could not be shown.','تعذّر عرض هذا الرقم.')}</p>;
  return <Notice kind="error" title={t('This page could not be shown.','تعذّر عرض هذه الصفحة.')} action={<button className="adm-btn" onClick={()=>this.setState({failed:false})}>{t('Retry','إعادة المحاولة')}</button>}>{t('The rest of the admin still works.','باقي الإدارة ما زال يعمل.')}</Notice>;
 }
}
export function Part({render}:{render:()=>React.ReactNode}){return <>{render()}</>;}

export function Skeleton({rows=5}:{rows?:number}){
 return <div className="adm-skel" role="status" aria-busy="true"><span className="adm-sr">…</span>{Array.from({length:rows},(_,i)=><i key={i} style={{width:(92-i*7)+'%'}}/>)}</div>;
}

export function Notice({kind,title,children,action}:{kind:'error'|'info'|'warn';title:string;children?:React.ReactNode;action?:React.ReactNode}){
 return <div className={'adm-notice '+kind} role={kind==='error'?'alert':'status'}><strong>{title}</strong>{children&&<p>{children}</p>}{action}</div>;
}

/** Renders the right state for a query. `isEmpty` decides the empty state. Children run only with good data. */
export function Query<T>({api,ctx,retry,isEmpty,empty,children}:{api:Api<T>;ctx:Ctx;retry:()=>void;isEmpty?:(d:T)=>boolean;empty?:React.ReactNode;children:(d:T)=>React.ReactNode}){
 const {t}=ctx;
 const [now,setNow]=useState(0);
 useEffect(()=>{const id=setInterval(()=>setNow(Date.now()),30000);setNow(Date.now());return()=>clearInterval(id);},[]);
 if(api.state==='loading')return <Skeleton/>;
 if(api.state==='forbidden')return <Forbidden ctx={ctx}/>;
 if(api.state==='error'||!api.data)return <Notice kind="error" title={t('This could not be loaded.','تعذّر تحميل هذه الصفحة.')} action={<button className="adm-btn" onClick={retry}>{t('Retry','إعادة المحاولة')}</button>}>{api.message}{api.requestId&&<> {t('Request id','معرّف الطلب')}: <bdi dir="ltr">{api.requestId}</bdi></>}</Notice>;
 const age=api.fetchedAt&&now?Math.round((now-api.fetchedAt)/60000):0;
 return <>
  {api.refreshFailed&&<Notice kind="warn" title={t('Showing the last data. Refreshing failed.','تُعرض آخر بيانات محمّلة. فشل التحديث.')} action={<button className="adm-btn" onClick={retry}>{t('Retry','إعادة المحاولة')}</button>}>{api.message}{api.requestId&&<> {t('Request id','معرّف الطلب')}: <bdi dir="ltr">{api.requestId}</bdi></>}</Notice>}
  {!api.refreshFailed&&age>=5&&<Notice kind="info" title={t('This data is '+age+' minutes old.','هذه البيانات عمرها '+ctx.num(age)+' دقيقة.')} action={<button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button>}/>}
  {isEmpty&&isEmpty(api.data)?(empty||<Empty ctx={ctx} title={t('Nothing here yet.','لا يوجد شيء بعد.')}/>):children(api.data)}
  {api.fetchedAt&&<p className="adm-updated">{t('Updated','آخر تحديث')} <time dateTime={new Date(api.fetchedAt).toISOString()}>{new Date(api.fetchedAt).toLocaleTimeString(ctx.lang?'ar-EG':'en-GB',{hour:'2-digit',minute:'2-digit'})}</time></p>}
 </>;
}

export function Empty({ctx,title,children}:{ctx:Ctx;title:string;children?:React.ReactNode}){void ctx;return <div className="adm-empty"><strong>{title}</strong>{children&&<p>{children}</p>}</div>;}
export function Forbidden({ctx}:{ctx:Ctx}){const {t}=ctx;return <Notice kind="warn" title={t('You do not have access to this page.','ليس لديك صلاحية الوصول إلى هذه الصفحة.')}>{t('Ask the owner if you need it.','اطلب من المالك إن احتجتها.')}</Notice>;}

export type Crumb={label:string;href?:string};
export function PageFrame({ctx,title,crumbs,actions,children}:{ctx:Ctx;title:string;crumbs:Crumb[];actions?:React.ReactNode;children:React.ReactNode}){
 const {t}=ctx;
 return <div className="adm-page">
  <nav aria-label={t('Breadcrumb','مسار التنقل')} className="adm-crumbs"><ol>{crumbs.map((c,i)=><li key={i} aria-current={i===crumbs.length-1?'page':undefined}>{c.href&&i<crumbs.length-1?<a href={c.href} onClick={e=>go(e,ctx,c.href!)}>{c.label}</a>:c.label}</li>)}</ol></nav>
  <header className="adm-head"><h1>{title}</h1>{actions&&<div className="adm-actions">{actions}</div>}</header>
  {children}
 </div>;
}

/** A side drawer (modal dialog) drawn in a portal. Focus moves into it on open and is kept inside (Tab and Shift+Tab
 *  wrap); Escape, the close button or a click on the backdrop closes it and focus returns to what opened it. It slides
 *  in from the end side with the kit drawer curve; under reduced motion the tokens are ~0 and the CSS turns it off. */
export function Drawer({ctx,title,onClose,children}:{ctx:Ctx;title:string;onClose:()=>void;children:React.ReactNode}){
 const box=useRef<HTMLDivElement>(null),opener=useRef<HTMLElement|null>(null);
 const titleId=useId();
 useEffect(()=>{
  opener.current=document.activeElement as HTMLElement|null;
  box.current?.querySelector<HTMLElement>('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')?.focus();
  const prev=document.body.style.overflow;document.body.style.overflow='hidden';
  return()=>{document.body.style.overflow=prev;opener.current?.focus?.();};
 },[]);
 const closeRef=useRef(onClose);useEffect(()=>{closeRef.current=onClose;});
 // The key handler is attached to the dialog node (not as a JSX prop, which jsx-a11y flags on role=dialog).
 useEffect(()=>{
  const el=box.current;if(!el)return;
  const onKey=(e:KeyboardEvent)=>{
   if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeRef.current();return;}
   if(e.key!=='Tab')return;
   const els=Array.from(el.querySelectorAll<HTMLElement>('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')).filter(x=>!x.hasAttribute('disabled'));
   if(!els.length)return;
   const first=els[0],last=els[els.length-1];
   if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
   else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
  };
  el.addEventListener('keydown',onKey);return()=>el.removeEventListener('keydown',onKey);
 },[]);
 return createPortal(<div className="adm-drawer-wrap">
  <div className="adm-drawer-backdrop" aria-hidden="true" onClick={onClose}/>
  <div ref={box} className="adm-drawer" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
   <div className="adm-drawer-head"><h2 id={titleId}>{title}</h2><button type="button" className="adm-btn" onClick={onClose}>{ctx.t('Close','إغلاق')}</button></div>
   {children}
  </div>
 </div>,document.body);
}

/** Plain left-click on a link goes through the client router (a history entry); anything else behaves as a normal link. */
export function go(e:React.MouseEvent,ctx:Ctx,href:string){if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;e.preventDefault();ctx.navigate(href);}

export function Pager({ctx,page,pages,count}:{ctx:Ctx;page:number;pages:number;count:number}){
 const {t}=ctx;
 return <div className="adm-pager"><span>{ctx.num(count)} {t('results','نتيجة')}</span>{pages>1&&<span><button className="adm-btn" disabled={page<=1} onClick={()=>ctx.setParams({page:String(page-1)},false)}>{t('Previous','السابق')}</button> <span aria-live="polite">{t('Page','صفحة')} {ctx.num(page)} / {ctx.num(pages)}</span> <button className="adm-btn" disabled={page>=pages} onClick={()=>ctx.setParams({page:String(page+1)},false)}>{t('Next','التالي')}</button></span>}</div>;
}
