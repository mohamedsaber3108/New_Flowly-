'use client';
// The sections of the web admin. Each one reads the staff API (/api/v1/admin/*, see .usam-ops/plan/ADMIN_API_MAP.md) and
// shows real states only: no fake data. Filters live in the URL (a history entry each), so Back works.
import React,{useEffect,useState} from 'react';
import {useAutoAnimate} from '@formkit/auto-animate/react';
import {Boundary,Drawer,Empty,Forbidden,Notice,PageFrame,Pager,Part,Query,Skeleton,go,useApi,when,type Ctx} from './frame';
import {reducedMotion} from './motion';
import {quoteAr,roleAr,statusAr,statuses} from './labels';
import LeadsTable,{DEFAULT_ORDERING,safeOrdering,type Lead} from './LeadsTable';
import LeadsLanes from './LeadsLanes';
export {Overview} from './kpi';

type Page<T>={count:number;page:number;total_pages:number;results:T[]};
// Arabic for the same statuses and history events (a native reader should check the wording).
const eventAr:Record<string,string>={submitted:'تم الإرسال',status_changed:'تغيّرت الحالة',note_updated:'تحديث الملاحظة',assigned:'تم التعيين',pipeline_updated:'تحديث داخلي'};
const auditActions=['auth.login','auth.login_failed','user.create','user.role_change','user.suspend','user.reactivate','user.delete','request.status_change','request.assign','request.note','request.pipeline','export.requests_csv','export.audit_log','settings.change','mfa.enrol_started','mfa.enrol_confirmed','mfa.recovery_used','mfa.reset','signin.locked','signin.unlocked','tokens.revoked','access.denied'];
const qs=(o:Record<string,string|null|undefined>)=>{const p=new URLSearchParams();Object.entries(o).forEach(([k,v])=>{if(v)p.set(k,v);});return p.toString();};

function Filters({ctx,children,onSubmit}:{ctx:Ctx;children:React.ReactNode;onSubmit?:()=>void}){return <form className="adm-filters" role="search" aria-label={ctx.t('Filters','عوامل التصفية')} onSubmit={e=>{e.preventDefault();onSubmit?.();}}>{children}</form>;}
function Select({ctx,label,param,options}:{ctx:Ctx;label:string;param:string;options:[string,string][]}){return <label className="adm-field">{label}<select value={ctx.search.get(param)||''} onChange={e=>ctx.setParams({[param]:e.target.value||null})}><option value="">{ctx.t('All','الكل')}</option>{options.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>;}
function SearchBox({ctx,param='q',label,initial,onSearch}:{ctx:Ctx;param?:string;label:string;initial?:string;onSearch?:(v:string)=>void}){
 const [v,setV]=useState(onSearch?initial||'':ctx.search.get(param)||'');
 // Typing does not add history entries; pressing Enter does (one entry per search).
 // With onSearch the text is kept in the page state and not in the URL (Leads: it can hold an email or phone).
 const commit=()=>{const s=v.trim();if(onSearch){if(s!==(initial||''))onSearch(s);}else if((ctx.search.get(param)||'')!==s)ctx.setParams({[param]:s||null});};
 return <label className="adm-field">{label}<input type="search" value={v} onChange={e=>setV(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();commit();}}} onBlur={commit}/></label>;
}

// --- Overview: KPI numbers (matrix ADM-02). Each shows its definition, period and time; a failed one shows no number. ---
type Sec={error:boolean;definition?:string;period?:string;as_of?:string;message?:string};
// The card body is a function, so it only runs when the section is good, and a field that is missing or the wrong
// shape is caught here: the card shows its own error and the rest of the page keeps working.
function Card({ctx,title,sec,children}:{ctx:Ctx;title:string;sec:Sec|undefined|null;children:()=>React.ReactNode}){
 const failed=<p className="adm-fail" role="alert">{ctx.t('This number could not be loaded.','تعذّر تحميل هذا الرقم.')}</p>;
 return <section className="adm-card" aria-label={title}><h2>{title}</h2>{!sec||sec.error?failed:<Boundary ctx={ctx} compact resetKey={sec}><Part render={children}/><p className="adm-def">{sec.definition} <em>{sec.period}</em>{sec.as_of&&<> · <time dateTime={sec.as_of}>{when(ctx,sec.as_of)}</time></>}</p></Boundary>}</section>;
}

// --- Leads ---------------------------------------------------------------------------------------------------------
type LegacyRow=Lead&{details:string;kind:string;audience:string;internal_note:string;date:string|null;time:string|null};
type Detail={reference:string;kind:string;audience:string;name:string;email:string;organization:string;details:Record<string,unknown>;status:string;internal_note:string;created_at:string;assigned_to:string|null;appointment:{date:string;time:string;status:string}|null;events:{event_type:string;status:string|null;actor:string|null;created_at:string}[]};
const PAGE=20,LANE_ROWS=100;
export function Leads({ctx}:{ctx:Ctx}){
 const {t,search}=ctx;
 const page=Math.max(1,Number(search.get('page'))||1);
 // The free-text search can hold an email or a phone number, so it stays in state and never goes in the URL.
 const [q,setQ]=useState('');
 const status=search.get('status')||'',quote=search.get('quote_status')||'',ordering=safeOrdering(search.get('ordering')),ref=search.get('ref')||'';
 // Lanes show the newest LANE_ROWS requests of the same list (the server caps a page at 100), always newest first whatever
 // the table is sorted by, so the "newest N of M" note is true. The table pages by PAGE and keeps the URL ordering.
 const lanes=search.get('view')==='lanes';
 const url='/api/v1/admin/leads/?'+qs({search:q,status,quote_status:quote,ordering:lanes?DEFAULT_ORDERING:ordering,page:lanes?'1':String(page),page_size:String(lanes?LANE_ROWS:PAGE)});
 // Until the new list route is deployed (404), fall back to the list the old console used, filtered here in the browser.
 const size=lanes?LANE_ROWS:PAGE;const legacy=async():Promise<Page<Lead>|null>=>{const r=await ctx.authed('/api/admin/requests');if(!r.ok)return null;const d=await r.json() as {requests:LegacyRow[]};const all=d.requests.filter(x=>(!status||x.status===status)&&(!q||[x.reference,x.name,x.organization,x.email,x.kind].join(' ').toLowerCase().includes(q.toLowerCase())));return {count:all.length,page,total_pages:Math.max(1,Math.ceil(all.length/size)),results:all.slice((page-1)*size,page*size)};};
 const [api,retry]=useApi<Page<Lead>>(ctx.authed,url,t,legacy);
 const readOnly=ctx.role==='viewer';
 return <PageFrame ctx={ctx} title={t('Leads','الطلبات')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('Leads','الطلبات')}]} actions={<button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button>}>
  <Filters ctx={ctx}>
   <SearchBox ctx={ctx} label={t('Search requests','ابحث في الطلبات')} initial={q} onSearch={v=>{setQ(v);if(search.get('page'))ctx.setParams({page:null});}}/>
   <Select ctx={ctx} label={t('Status','الحالة')} param="status" options={statuses.map(([v,l])=>[v,ctx.lang?statusAr[v]:l])}/>
   <Select ctx={ctx} label={t('Quote','العرض')} param="quote_status" options={Object.keys(quoteAr).map(v=>[v,ctx.lang?quoteAr[v]:v])}/>
  </Filters>
  <div className={'adm-split'+(ref?' has-detail':'')}>
   <div>
    <div className="adm-toolbar has-toggle">
     <div className="adm-viewtoggle" role="group" aria-label={t('View','العرض')}>
      <button type="button" aria-pressed={!lanes} onClick={()=>{if(lanes)ctx.setParams({view:null});}}>{t('Table','جدول')}</button>
      <button type="button" aria-pressed={lanes} onClick={()=>{if(!lanes)ctx.setParams({view:'lanes',page:null});}}>{t('Lanes','مسارات')}</button>
     </div>
    </div>
    <Query api={api} ctx={ctx} retry={retry}>{d=>lanes?<LeadsLanes ctx={ctx} rows={d.results} total={d.count} activeRef={ref}/>:<>
     <LeadsTable ctx={ctx} rows={d.results} ordering={ordering} activeRef={ref}/>
     <Pager ctx={ctx} page={d.page} pages={d.total_pages} count={d.count}/>
    </>}</Query>
   </div>
   {ref&&<LeadDetail ctx={ctx} reference={ref} readOnly={readOnly} onSaved={retry}/>}
  </div>
  <p className="adm-foot"><a href="/admin/classic">{t('Classic console','الواجهة القديمة')}</a></p>
 </PageFrame>;
}
function LeadDetail({ctx,reference,readOnly,onSaved}:{ctx:Ctx;reference:string;readOnly:boolean;onSaved:()=>void}){
 const {t}=ctx;
 const [api,retry]=useApi<Detail>(ctx.authed,'/api/v1/admin/requests/'+encodeURIComponent(reference)+'/',t);
 return <aside className="adm-detail" aria-label={t('Request detail','تفاصيل الطلب')}>
  <button className="adm-btn" onClick={()=>ctx.setParams({ref:null},false)}>{t('Close','إغلاق')}</button>
  <Query api={api} ctx={ctx} retry={retry}>{d=><DetailBody key={d.reference+d.status+d.internal_note} ctx={ctx} d={d} readOnly={readOnly} onSaved={()=>{retry();onSaved();}}/>}</Query>
 </aside>;
}
function DetailBody({ctx,d,readOnly,onSaved}:{ctx:Ctx;d:Detail;readOnly:boolean;onSaved:()=>void}){
 const {t}=ctx;
 const [status,setStatus]=useState(d.status),[note,setNote]=useState(d.internal_note||''),[busy,setBusy]=useState(false),[msg,setMsg]=useState<{ok:boolean;text:string}|null>(null);
 async function save(){setBusy(true);setMsg(null);try{const r=await ctx.authed('/api/admin/requests/'+encodeURIComponent(d.reference),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({status,internalNote:note})});if(!r.ok)throw Error(r.status===403?t('Your role is read-only.','دورك للقراءة فقط.'):t('Unable to save','تعذّر الحفظ'));setMsg({ok:true,text:status!==d.status?t('Saved. The customer was emailed the new status.','تم الحفظ. أُرسلت الحالة الجديدة للعميل بالبريد.'):t('Saved.','تم الحفظ.')});onSaved();}catch(e){setMsg({ok:false,text:e instanceof Error?e.message:t('Unable to save','تعذّر الحفظ')});}finally{setBusy(false);}}
 return <div>
  <h2>{d.organization}</h2>
  <p>{d.name} · <a href={'mailto:'+d.email}><bdi dir="ltr">{d.email}</bdi></a></p>
  <p>{when(ctx,d.created_at)} {t('Cairo','القاهرة')}</p>
  {d.appointment&&<p>{t('Preferred consultation','الاستشارة المفضّلة')}: <bdi dir="ltr">{d.appointment.date} · {d.appointment.time}</bdi> ({d.appointment.status})</p>}
  <div className="adm-brief"><strong>{t('Customer brief','ملخّص العميل')}</strong><pre dir="ltr">{JSON.stringify(d.details,null,2)}</pre></div>
  <label className="adm-field">{t('Status','الحالة')}<select value={status} disabled={readOnly} onChange={e=>setStatus(e.target.value)}>{statuses.map(([v,l])=><option key={v} value={v}>{ctx.lang?statusAr[v]:l}</option>)}</select></label>
  <label className="adm-field">{t('Private team note','ملاحظة داخلية للفريق')}<textarea rows={5} maxLength={3000} value={note} readOnly={readOnly} onChange={e=>setNote(e.target.value)}/></label>
  {readOnly?<p className="adm-note">{t('Your role is read-only.','دورك للقراءة فقط.')}</p>:<button className="adm-btn primary" disabled={busy} onClick={()=>void save()}>{t('Save follow-up','احفظ المتابعة')}</button>}
  {msg&&<p role={msg.ok?'status':'alert'} className={msg.ok?'adm-ok':'adm-fail'}>{msg.text}</p>}
  <p className="adm-note">{t('Changing the status emails the customer. It does not create a meeting link; send the invitation yourself.','تغيير الحالة يرسل بريدًا للعميل. لا يُنشئ رابط اجتماع؛ أرسل الدعوة بنفسك.')}</p>
  {ctx.role==='owner'&&<p><a href={'/admin/audit?request='+encodeURIComponent(d.reference)} onClick={e=>go(e,ctx,'/admin/audit?request='+encodeURIComponent(d.reference))}>{t('Audit trail of this request','سجل التدقيق لهذا الطلب')}</a></p>}
  {d.events.length>0&&<div className="adm-brief"><strong>{t('History','السجل')}</strong><ul>{d.events.map((ev,i)=><li key={i}>{when(ctx,ev.created_at)} · {ctx.lang?eventAr[ev.event_type]||ev.event_type:ev.event_type.replaceAll('_',' ')}{ev.status?' → '+(ctx.lang?statusAr[ev.status]||ev.status:ev.status):''}{ev.actor?' · '+ev.actor:''}</li>)}</ul></div>}
 </div>;
}

// --- Team and roles ------------------------------------------------------------------------------------------------
type Member={uuid:string;email:string;full_name:string;role:string;status:string;is_active:boolean;last_login:string|null;mfa_enabled:boolean};
export function Team({ctx}:{ctx:Ctx}){
 const {t,search}=ctx;const page=Math.max(1,Number(search.get('page'))||1);
 const url='/api/v1/admin/team/?'+qs({search:search.get('q'),role:search.get('role'),mfa_enabled:search.get('mfa'),page:String(page)});
 const [api,retry]=useApi<Page<Member>>(ctx.authed,url,t);
 return <PageFrame ctx={ctx} title={t('Team and roles','الفريق والأدوار')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('Team and roles','الفريق والأدوار')}]} actions={<button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button>}>
  <Filters ctx={ctx}><SearchBox ctx={ctx} label={t('Search people','ابحث عن شخص')}/><Select ctx={ctx} label={t('Role','الدور')} param="role" options={[['owner',ctx.lang?roleAr.owner:'Owner'],['staff',ctx.lang?roleAr.staff:'Staff'],['viewer',ctx.lang?roleAr.viewer:'Viewer']]}/><Select ctx={ctx} label={t('Two-step verification','التحقق بخطوتين')} param="mfa" options={[['true',t('On','مفعّل')],['false',t('Off','غير مفعّل')]]}/></Filters>
  <Query api={api} ctx={ctx} retry={retry} isEmpty={d=>d.results.length===0}>{d=><>
   <table className="adm-table"><caption className="adm-sr">{t('Team','الفريق')}</caption><thead><tr><th scope="col">{t('Person','الشخص')}</th><th scope="col">{t('Role','الدور')}</th><th scope="col">{t('Two-step','خطوتان')}</th><th scope="col">{t('Last sign-in','آخر دخول')}</th></tr></thead>
   <tbody>{d.results.map(m=><tr key={m.uuid}><th scope="row"><strong><bdi dir="auto">{m.full_name||'—'}</bdi></strong><small><bdi dir="ltr">{m.email}</bdi></small></th><td>{ctx.lang?roleAr[m.role]||m.role:m.role}{!m.is_active&&<> · {t('inactive','غير نشط')}</>}</td><td>{m.mfa_enabled?t('On','مفعّل'):t('Off','غير مفعّل')}</td><td>{when(ctx,m.last_login)}</td></tr>)}</tbody></table>
   <Pager ctx={ctx} page={d.page} pages={d.total_pages} count={d.count}/>
  </>}</Query>
  <RoleMatrix ctx={ctx}/>
 </PageFrame>;
}
// The role matrix is read only and mirrors ROLE_PERMISSIONS in backend/apps/core/permissions.py (leads, analytics, users,
// settings, engines for all three roles; audit and security for the owner only) and the section list in AdminApp:
// the server checks every call; this table only explains who can do what.
const MATRIX:[string,string,boolean,boolean,boolean][]=[
 ['Overview','النظرة العامة',true,true,true],
 ['Leads (read)','الطلبات (قراءة)',true,true,true],
 ['Settings (read)','الإعدادات (قراءة)',true,true,true],
 ['Change a request status or note','تغيير حالة الطلب أو ملاحظته',true,true,false],
 ['Engines (read)','المحرّكات (قراءة)',true,true,true],
 ['Team and roles (read)','الفريق والأدوار (قراءة)',true,true,true],
 ['Audit','التدقيق',true,false,false],
 ['Security','الأمان',true,false,false],
];
function RoleMatrix({ctx}:{ctx:Ctx}){
 const {t}=ctx;
 const mark=(b:boolean)=><span className={b?'adm-yes':'adm-no'}><span aria-hidden="true">{b?'✓':'—'}</span><span className="adm-sr">{b?t('allowed','مسموح'):t('not allowed','غير مسموح')}</span></span>;
 return <section className="adm-matrix" aria-labelledby="adm-matrix-h">
  <h2 id="adm-matrix-h">{t('Role matrix','مصفوفة الأدوار')}</h2>
  <table className="adm-table"><caption className="adm-sr">{t('What each role can do','ما يستطيعه كل دور')}</caption>
   <thead><tr><th scope="col">{t('Action','الإجراء')}</th><th scope="col">{t('Owner','مالك')}</th><th scope="col">{t('Staff','فريق')}</th><th scope="col">{t('Viewer','مشاهد')}</th></tr></thead>
   <tbody>{MATRIX.map(([en,ar,o,s,v])=><tr key={en}><th scope="row">{t(en,ar)}</th><td>{mark(o)}</td><td>{mark(s)}</td><td>{mark(v)}</td></tr>)}</tbody></table>
  <p className="adm-note">{t('Read only. Roles are changed outside this page for now.','للقراءة فقط. تُغيَّر الأدوار خارج هذه الصفحة حاليًا.')}</p>
 </section>;
}

// --- Audit ---------------------------------------------------------------------------------------------------------
type Entry={id:number;time:string;actor_label:string;actor_role:string;action:string;action_label:string;target_type:string;target_id:string;result:string;reason:string;request_id?:string};
// Owner only (audit:read). Filters in the URL (actor, action, result, date range, request id, request reference); the
// free-text search stays in page state. With ?request=<reference> the page shows that request's timeline (ADM-15),
// oldest first. A row opens a read-only detail drawer.
const resultAr:Record<string,string>={success:'نجاح',denied:'مرفوض',failed:'فشل'};
function DateBox({ctx,param,label}:{ctx:Ctx;param:string;label:string}){return <label className="adm-field">{label}<input type="date" value={ctx.search.get(param)||''} onChange={e=>ctx.setParams({[param]:e.target.value||null})}/></label>;}
export function Audit({ctx}:{ctx:Ctx}){
 const {t,search}=ctx;const page=Math.max(1,Number(search.get('page'))||1);
 // Typed values (free text, actor email, request id, request reference) can be personal data: page state only, never
 // the URL. The URL keeps the non-personal filters (action, result, date range) and ?request= from in-app links only.
 const [q,setQ]=useState(''),[actor,setActor]=useState(''),[reqId,setReqId]=useState(''),[typedRef,setTypedRef]=useState('');
 const [open,setOpen]=useState<Entry|null>(null);
 const request=typedRef||search.get('request')||'';
 // Dates go to the server as plain YYYY-MM-DD: the server filters on time__date in TIME_ZONE Africa/Cairo, so each day
 // is a whole Cairo day (DST included) and "to" covers its whole day. A full time with an offset would be refused by
 // its DateFilter. Anything that is not a valid date is not sent.
 const day=(v:string|null)=>v&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!Number.isNaN(Date.parse(v+'T12:00:00Z'))?v:null;
 const from=day(search.get('from')),to=day(search.get('to'));
 const resetPage=()=>{if(search.get('page'))ctx.setParams({page:null});};
 const url='/api/v1/admin/audit/?'+qs({search:q,action:search.get('action'),result:search.get('result'),request,actor,request_id:reqId,time_from:from,time_to:to,ordering:request?'time':null,page:String(page)});
 const [api,retry]=useApi<Page<Entry>>(ctx.authed,url,t);
 const [list,enableAnimation]=useAutoAnimate<HTMLElement>({duration:150});
 useEffect(()=>{enableAnimation(!reducedMotion());},[enableAnimation]);
 const label=(e:Entry)=>{const parts=(e.action_label||e.action).split(' / ');return ctx.lang&&parts[1]?parts[1]:parts[0];};
 const res=(r:string)=>ctx.lang?resultAr[r]||r:r;
 const rowBtn=(e:Entry,children:React.ReactNode)=><button type="button" className="adm-rowbtn" aria-haspopup="dialog" onClick={()=>setOpen(e)}>{children}</button>;
 return <PageFrame ctx={ctx} title={request?t('Audit timeline','الخط الزمني للتدقيق'):t('Audit','التدقيق')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('Audit','التدقيق')}]} actions={<button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button>}>
  <Filters ctx={ctx}>
   <SearchBox ctx={ctx} label={t('Search','بحث')} initial={q} onSearch={v=>{setQ(v);if(search.get('page'))ctx.setParams({page:null});}}/>
   <SearchBox ctx={ctx} label={t('Actor email','بريد المنفّذ')} initial={actor} onSearch={v=>{setActor(v);resetPage();}}/>
   <Select ctx={ctx} label={t('Action','الإجراء')} param="action" options={auditActions.map(a=>[a,a])}/>
   <Select ctx={ctx} label={t('Result','النتيجة')} param="result" options={[['success',res('success')],['denied',res('denied')],['failed',res('failed')]]}/>
   <DateBox ctx={ctx} param="from" label={t('From','من')}/>
   <DateBox ctx={ctx} param="to" label={t('To','إلى')}/>
   <SearchBox ctx={ctx} label={t('Request id','معرّف الطلب')} initial={reqId} onSearch={v=>{setReqId(v);resetPage();}}/>
   <SearchBox ctx={ctx} label={t('Request reference','رقم الطلب')} initial={typedRef} onSearch={v=>{setTypedRef(v);resetPage();}}/>
  </Filters>
  {request&&<p className="adm-note">{t('Everything recorded for request ','كل ما سُجّل للطلب ')}<bdi dir="ltr">{request}</bdi>, {t('oldest first.','الأقدم أولًا.')} <a href={'/admin/leads?ref='+encodeURIComponent(request)} onClick={e=>go(e,ctx,'/admin/leads?ref='+encodeURIComponent(request))}>{t('Open the request','افتح الطلب')}</a></p>}
  <Query api={api} ctx={ctx} retry={retry} isEmpty={d=>d.results.length===0} empty={<Empty ctx={ctx} title={t('No audit entries match.','لا سجلات مطابقة.')}>{t('Change or clear the filters.','غيّر عوامل التصفية أو أزلها.')}</Empty>}>{d=><>
   {request
    ?<ol className="adm-timeline" ref={list as React.Ref<HTMLOListElement>} aria-label={t('Timeline','الخط الزمني')}>{d.results.map(e=><li key={e.id}>{rowBtn(e,<><strong>{label(e)}</strong><small>{when(ctx,e.time)} · <bdi dir="ltr">{e.actor_label||'—'}</bdi> · {res(e.result)}</small></>)}</li>)}</ol>
    :<table className="adm-table adm-audit"><caption className="adm-sr">{t('Audit log','سجل التدقيق')}</caption><thead><tr><th scope="col">{t('Time','الوقت')}</th><th scope="col">{t('Actor','المنفّذ')}</th><th scope="col">{t('Action','الإجراء')}</th><th scope="col">{t('Target','الهدف')}</th><th scope="col">{t('Result','النتيجة')}</th></tr></thead>
     <tbody ref={list as React.Ref<HTMLTableSectionElement>}>{d.results.map(e=><tr key={e.id}><th scope="row">{rowBtn(e,when(ctx,e.time))}</th><td><bdi dir="ltr">{e.actor_label||'—'}</bdi></td><td>{label(e)}</td><td><bdi dir="ltr">{e.target_type} {e.target_id}</bdi></td><td className={e.result==='success'?'':'adm-err'}>{res(e.result)}{e.reason&&<small><bdi dir="auto">{e.reason}</bdi></small>}</td></tr>)}</tbody></table>}
   <Pager ctx={ctx} page={d.page} pages={d.total_pages} count={d.count}/>
  </>}</Query>
  {open&&<Drawer ctx={ctx} title={t('Audit entry','سجل تدقيق')+' #'+open.id} onClose={()=>setOpen(null)}>
   <dl className="adm-dl">
    <dt>{t('Time','الوقت')}</dt><dd>{when(ctx,open.time)}</dd>
    <dt>{t('Actor','المنفّذ')}</dt><dd><bdi dir="ltr">{open.actor_label||'—'}</bdi>{open.actor_role&&<> · {ctx.lang?roleAr[open.actor_role]||open.actor_role:open.actor_role}</>}</dd>
    <dt>{t('Action','الإجراء')}</dt><dd>{label(open)} <small><bdi dir="ltr">{open.action}</bdi></small></dd>
    <dt>{t('Target','الهدف')}</dt><dd><bdi dir="ltr">{open.target_type} {open.target_id}</bdi></dd>
    <dt>{t('Result','النتيجة')}</dt><dd>{res(open.result)}</dd>
    <dt>{t('Reason','السبب')}</dt><dd>{open.reason?<bdi dir="auto">{open.reason}</bdi>:'—'}</dd>
    <dt>{t('Request id','معرّف الطلب')}</dt><dd><bdi dir="ltr">{open.request_id||'—'}</bdi></dd>
   </dl>
   <p className="adm-note">{t('Read only. IP address, browser and before/after values are not shown here.','للقراءة فقط. لا تظهر هنا عناوين IP ولا المتصفح ولا القيم قبل/بعد.')}</p>
   {open.target_type==='request'&&!request&&<p><a href={'/admin/audit?request='+encodeURIComponent(open.target_id)} onClick={e=>{setOpen(null);setTypedRef('');go(e,ctx,'/admin/audit?request='+encodeURIComponent(open.target_id));}}>{t('Timeline of this request','الخط الزمني لهذا الطلب')}</a></p>}
  </Drawer>}
 </PageFrame>;
}

// --- Security, settings, engines (read only) -----------------------------------------------------------------------
type Sec2=Sec&Record<string,unknown>;
type Security={error:boolean;rules:Sec2&{require_staff_mfa:boolean;shared_admin_token_allowed:boolean;lockout_attempts:number;lockout_seconds:number};mfa:Sec2&{team_total:number;enrolled:number;not_enrolled:number};last_24_hours:Sec2&{failed_sign_ins:number;sign_in_locks:number;access_denied:number;mfa_resets:number}};
// Seconds to whole minutes. Not a real number (null, a string, NaN) stays NaN, so num() shows a dash: null/60 would be 0.
const minutes=(s:unknown)=>typeof s==='number'&&Number.isFinite(s)?Math.round(s/60):NaN;
export function Security({ctx}:{ctx:Ctx}){
 const {t,num}=ctx;const [api,retry]=useApi<Security>(ctx.authed,'/api/v1/admin/security/',t);
 const yes=(b:boolean)=>b?t('On','مفعّل'):t('Off','غير مفعّل');
 return <PageFrame ctx={ctx} title={t('Security (two-step verification)','الأمان (التحقق بخطوتين)')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('Security','الأمان')}]} actions={<><button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button><a className="adm-btn" href="/account/mfa/enroll/">{t('Set up two-step verification','فعّل التحقق بخطوتين')}</a></>}>
  <Query api={api} ctx={ctx} retry={retry}>{s=><div className="adm-grid">
   <Card ctx={ctx} title={t('Rules','القواعد')} sec={s.rules}>{()=><><dl className="adm-dl"><dt>{t('Two-step required for the team','التحقق بخطوتين إلزامي')}</dt><dd>{yes(s.rules.require_staff_mfa)}</dd><dt>{t('Shared admin token allowed','رمز الإدارة المشترك مسموح')}</dt><dd>{yes(s.rules.shared_admin_token_allowed)}</dd></dl></>}</Card>
   <Card ctx={ctx} title={t('Lockout and sessions','القفل والجلسات')} sec={s.rules}>{()=><><dl className="adm-dl"><dt>{t('Sign-in lock after','قفل الدخول بعد')}</dt><dd>{num(s.rules.lockout_attempts)} {t('failed tries','محاولات فاشلة')}</dd><dt>{t('Lock lasts','مدة القفل')}</dt><dd>{num(minutes(s.rules.lockout_seconds))} {t('minutes','دقيقة')}</dd><dt>{t('Locked in the last 24 hours','قفل خلال آخر ٢٤ ساعة')}</dt><dd>{s.last_24_hours.error?<span className="adm-fail">{t('Could not be loaded.','تعذّر التحميل.')}</span>:num(s.last_24_hours.sign_in_locks)}</dd><dt>{t('Session limit','حد الجلسة')}</dt><dd>{typeof s.rules.session_seconds==='number'&&Number.isFinite(s.rules.session_seconds)?<>{num(minutes(s.rules.session_seconds))} {t('minutes, then sign in again','دقيقة ثم تسجيل دخول جديد')}</>:<span className="adm-note">{t('Not reported by the server yet.','لا يرسله الخادم بعد.')}</span>}</dd></dl></>}</Card>
   <Card ctx={ctx} title={t('Two-step coverage','تغطية التحقق بخطوتين')} sec={s.mfa}>{()=><><p className="adm-big">{num(s.mfa.enrolled)} / {num(s.mfa.team_total)}</p><p>{num(s.mfa.not_enrolled)} {t('not set up','لم يفعّلوه')} · <a href="/admin/team?mfa=false" onClick={e=>go(e,ctx,'/admin/team?mfa=false')}>{t('Show them','اعرضهم')}</a></p></>}</Card>
   <Card ctx={ctx} title={t('Last 24 hours','آخر ٢٤ ساعة')} sec={s.last_24_hours}>{()=><><dl className="adm-dl"><dt>{t('Failed sign-ins','دخول فاشل')}</dt><dd>{num(s.last_24_hours.failed_sign_ins)}</dd><dt>{t('Sign-in locks','قفل الدخول')}</dt><dd>{num(s.last_24_hours.sign_in_locks)}</dd><dt>{t('Access denied','رفض وصول')}</dt><dd>{num(s.last_24_hours.access_denied)}</dd><dt>{t('Two-step resets','إعادة تعيين التحقق')}</dt><dd>{num(s.last_24_hours.mfa_resets)}</dd></dl></>}</Card>
  </div>}</Query>
  <MfaPeople ctx={ctx}/>
 </PageFrame>;
}
// Two-step status per team member, from the team route (the security route only has the totals).
function MfaPeople({ctx}:{ctx:Ctx}){
 const {t}=ctx;
 // One page of at most 100 people (the API max). A bigger team gets a note and a link to the full, paged team list.
 // The "not set up" link uses ?mfa_enabled=false, a real server filter (TeamMemberFilter.filter_mfa in staff_api.py).
 const [api,retry]=useApi<Page<Member>>(ctx.authed,'/api/v1/admin/team/?page_size=100',t);
 const [body,enableAnimation]=useAutoAnimate<HTMLTableSectionElement>({duration:150});
 useEffect(()=>{enableAnimation(!reducedMotion());},[enableAnimation]);
 return <section className="adm-card adm-mfa" aria-labelledby="adm-mfa-h"><h2 id="adm-mfa-h">{t('Two-step verification per person','التحقق بخطوتين لكل شخص')}</h2>
  <Query api={api} ctx={ctx} retry={retry} isEmpty={d=>d.results.length===0}>{d=><><table className="adm-table"><caption className="adm-sr">{t('Two-step verification per person','التحقق بخطوتين لكل شخص')}</caption><thead><tr><th scope="col">{t('Person','الشخص')}</th><th scope="col">{t('Role','الدور')}</th><th scope="col">{t('Two-step','خطوتان')}</th><th scope="col">{t('Status','الحالة')}</th></tr></thead>
   <tbody ref={body}>{d.results.map(m=><tr key={m.uuid}><th scope="row"><strong><bdi dir="auto">{m.full_name||'—'}</bdi></strong><small><bdi dir="ltr">{m.email}</bdi></small></th><td>{ctx.lang?roleAr[m.role]||m.role:m.role}</td><td className={m.mfa_enabled?'adm-yes':'adm-err'}>{m.mfa_enabled?t('On','مفعّل'):t('Off','غير مفعّل')}</td><td>{m.is_active?t('Active','نشط'):t('Inactive','غير نشط')}</td></tr>)}</tbody></table>
   {d.count>d.results.length&&<p className="adm-note adm-cap" role="status">{t('Showing the first '+d.results.length+' of '+d.count+' people.','يُعرض أول '+ctx.num(d.results.length)+' من '+ctx.num(d.count)+' شخص.')} <a href="/admin/team?mfa=false" onClick={e=>go(e,ctx,'/admin/team?mfa=false')}>{t('See everyone without two-step in the team list','اعرض كل من لم يفعّل التحقق في قائمة الفريق')}</a></p>}
  </>}</Query>
 </section>;
}
type SettingsData={error:boolean;settings:Sec2&{assistant_enabled:boolean;intake_enabled:boolean;booking_weekdays:number[];slot_times:string[];booking_horizon_days:number;blocked_days:{date:string;reason:string}[];mail:string;updated_at:string|null;updated_by:string|null;admin_link?:string|null}};
export function SettingsPage({ctx}:{ctx:Ctx}){
 const {t,num}=ctx;const [api,retry]=useApi<SettingsData>(ctx.authed,'/api/v1/admin/settings/',t);
 const on=(b:boolean)=>b?t('On','مفعّل'):t('Off','غير مفعّل');
 const days=ctx.lang?['الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت','الأحد']:['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
 return <PageFrame ctx={ctx} title={t('Settings','الإعدادات')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('Settings','الإعدادات')}]} actions={<button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button>}>
  {/* Read only for every role (owner decision): no edit form, no confirm dialog, no write route. The owner gets a link to
      the Django admin settings page; its path (the secret ADMIN_URL) comes from the server as admin_link, never from here. */}
  <Query api={api} ctx={ctx} retry={retry}>{d=>{const s=d.settings;return <><Notice kind="info" title={t('Read only here.','للقراءة فقط هنا.')}>{ctx.role==='owner'?(s?.admin_link?<a href={s.admin_link} target="_blank" rel="noopener noreferrer">{t('Change settings in the Django admin','غيّر الإعدادات من لوحة Django')}</a>:t('The Django admin link is not available.','رابط لوحة Django غير متاح.')):t('Only the owner can change settings.','المالك فقط يمكنه تغيير الإعدادات.')}</Notice><Card ctx={ctx} title={t('Booking and switches','الحجز والمفاتيح')} sec={s}>{()=><><dl className="adm-dl"><dt>{t('New requests','الطلبات الجديدة')}</dt><dd>{on(s.intake_enabled)}</dd><dt>{t('Assistant','المساعد')}</dt><dd>{on(s.assistant_enabled)}</dd><dt>{t('Booking days','أيام الحجز')}</dt><dd>{s.booking_weekdays.map(n=>days[n]).join(', ')}</dd><dt>{t('Time slots (Cairo)','المواعيد (القاهرة)')}</dt><dd><bdi dir="ltr">{s.slot_times.join(' · ')}</bdi></dd><dt>{t('How far ahead','كم يوم مقدّمًا')}</dt><dd>{num(s.booking_horizon_days)}</dd><dt>{t('Blocked days','أيام محجوبة')}</dt><dd>{s.blocked_days.length?<ul className="adm-plain">{s.blocked_days.map(b=><li key={b.date}><bdi dir="ltr">{b.date}</bdi>{b.reason&&<> · <bdi dir="auto">{b.reason}</bdi></>}</li>)}</ul>:t('None','لا يوجد')}</dd><dt>{t('Email sending','إرسال البريد')}</dt><dd><bdi dir="ltr">{s.mail}</bdi></dd><dt>{t('Last changed','آخر تعديل')}</dt><dd>{when(ctx,s.updated_at)}{s.updated_by&&<> · <bdi dir="ltr">{s.updated_by}</bdi></>}</dd></dl></>}</Card></>;}}</Query>
 </PageFrame>;
}
type Engines={error:boolean;engines:{name:string;description:string;version:string;enabled:boolean;health:{last_ok_at:string|null;last_error:string|null}}[]|null;message?:string};
export function EnginesPage({ctx}:{ctx:Ctx}){
 const {t}=ctx;const [api,retry]=useApi<Engines>(ctx.authed,'/api/v1/admin/engines/',t);
 return <PageFrame ctx={ctx} title={t('Engines','المحرّكات')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('Engines','المحرّكات')}]} actions={<button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button>}>
  <Query api={api} ctx={ctx} retry={retry} isEmpty={d=>!d.error&&!!d.engines&&d.engines.length===0} empty={<Empty ctx={ctx} title={t('No engines are registered.','لا توجد محرّكات مسجّلة.')}/>}>{d=>d.error||!d.engines
   ?<Notice kind="error" title={t('The engine list could not be loaded.','تعذّر تحميل قائمة المحرّكات.')} action={<button className="adm-btn" onClick={retry}>{t('Retry','إعادة المحاولة')}</button>}>{d.message}{api.requestId&&<> {t('Request id','معرّف الطلب')}: <bdi dir="ltr">{api.requestId}</bdi></>}</Notice>
   :<EngineTable ctx={ctx} engines={d.engines}/>}</Query>
 </PageFrame>;
}
type Engine=NonNullable<Engines['engines']>[number];
function EngineTable({ctx,engines}:{ctx:Ctx;engines:Engine[]}){
 const {t}=ctx;
 const [body,enableAnimation]=useAutoAnimate<HTMLTableSectionElement>({duration:150});
 useEffect(()=>{enableAnimation(!reducedMotion());},[enableAnimation]);
 const broken=engines.filter(e=>e.enabled&&e.health.last_error).length;
 return <>
  {broken>0&&<Notice kind="warn" title={t(broken+' engine(s) report a problem.','محرّكات تبلغ عن مشكلة: '+ctx.num(broken))}/>}
  <table className="adm-table adm-engines"><caption className="adm-sr">{t('Engines','المحرّكات')}</caption><thead><tr><th scope="col">{t('Module','الوحدة')}</th><th scope="col">{t('Version','الإصدار')}</th><th scope="col">{t('Switched','التشغيل')}</th><th scope="col">{t('Last check','آخر فحص')}</th><th scope="col">{t('Health','الحالة')}</th></tr></thead>
   <tbody ref={body}>{engines.map(e=>{
    // Three states: disabled (switched off, not checked), problem (last_error), working. A disabled engine never
    // shows "Working" or "Never": it is not expected to run.
    const state=!e.enabled?'disabled':e.health.last_error?'problem':'working';
    return <tr key={e.name} className={state==='problem'?'adm-bad':state==='disabled'?'adm-off':''} data-state={state}><th scope="row"><strong><bdi dir="auto">{e.description}</bdi></strong><small><bdi dir="ltr">{e.name}</bdi></small></th><td><bdi dir="ltr">{e.version||'—'}</bdi></td><td>{e.enabled?t('On','مفعّل'):t('Off','متوقف')}</td>
     <td>{state==='disabled'?<span className="adm-note">{t('Not checked while disabled','لا يُفحص وهو متوقف')}</span>:e.health.last_ok_at?when(ctx,e.health.last_ok_at):<span className="adm-err">{t('Never','أبدًا')}</span>}</td>
     <td>{state==='disabled'?<span className="adm-pill adm-disabled">{t('Disabled','متوقف')}</span>:state==='problem'?<span className="adm-err" role="status">{t('Problem','مشكلة')}: <bdi dir="auto">{e.health.last_error}</bdi></span>:<span className="adm-yes">{t('Working','يعمل')}</span>}</td></tr>;
   })}</tbody></table>
 </>;
}
export function AiPage({ctx}:{ctx:Ctx}){
 const {t}=ctx;
 return <PageFrame ctx={ctx} title={t('AI assistant','المساعد الذكي')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('AI','الذكاء')}]}>
  <Empty ctx={ctx} title={t('Not available yet.','غير متاح بعد.')}>{t('The admin AI (read tools first, then confirmed changes) has no backend yet. Nothing is shown here until it exists.','المساعد الذكي للإدارة (أدوات قراءة أولًا ثم تغييرات بتأكيد) لا يملك خدمة بعد. لن يظهر شيء هنا حتى توجد.')}</Empty>
 </PageFrame>;
}
export function NotFound({ctx}:{ctx:Ctx}){return <PageFrame ctx={ctx} title={ctx.t('Page not found','الصفحة غير موجودة')} crumbs={[{label:'Flowly',href:'/admin'}]}><Empty ctx={ctx} title={ctx.t('There is no such admin page.','لا توجد صفحة بهذا الاسم.')}><a href="/admin" onClick={e=>go(e,ctx,'/admin')}>{ctx.t('Back to overview','العودة للنظرة العامة')}</a></Empty></PageFrame>;}
export {Forbidden,Skeleton};
