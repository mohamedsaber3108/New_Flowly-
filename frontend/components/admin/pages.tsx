'use client';
// The sections of the web admin. Each one reads the staff API (/api/v1/admin/*, see .usam-ops/plan/ADMIN_API_MAP.md) and
// shows real states only: no fake data. Filters live in the URL (a history entry each), so Back works.
import React,{useState} from 'react';
import {Download} from 'lucide-react';
import {Boundary,Empty,Forbidden,Notice,PageFrame,Pager,Part,Query,Skeleton,go,useApi,type Ctx} from './frame';

type Page<T>={count:number;page:number;total_pages:number;results:T[]};
const statuses=[['pending_review','Pending review'],['in_review','In review'],['needs_information','Needs information'],['proposal_preparing','Proposal preparing'],['proposal_sent','Proposal sent'],['confirmed','Confirmed'],['completed','Completed'],['declined','Declined'],['canceled','Canceled']];
// Arabic for the same statuses and history events (a native reader should check the wording).
const statusAr:Record<string,string>={pending_review:'بانتظار المراجعة',in_review:'قيد المراجعة',needs_information:'نحتاج معلومات',proposal_preparing:'جارٍ إعداد العرض',proposal_sent:'تم إرسال العرض',confirmed:'مؤكد',completed:'مكتمل',declined:'تعذّر التنفيذ',canceled:'ملغي'};
const quoteAr:Record<string,string>={none:'بلا عرض',sent:'أُرسل عرض',accepted:'عرض مقبول',lost:'عرض خاسر'};
const roleAr:Record<string,string>={owner:'مالك',staff:'فريق',viewer:'مشاهد'};
const eventAr:Record<string,string>={submitted:'تم الإرسال',status_changed:'تغيّرت الحالة',note_updated:'تحديث الملاحظة',assigned:'تم التعيين',pipeline_updated:'تحديث داخلي'};
const auditActions=['auth.login','auth.login_failed','user.create','user.role_change','user.suspend','user.reactivate','user.delete','request.status_change','request.assign','request.note','request.pipeline','export.requests_csv','export.audit_log','settings.change','mfa.enrol_started','mfa.enrol_confirmed','mfa.recovery_used','mfa.reset','signin.locked','signin.unlocked','tokens.revoked','access.denied'];
const stageLabel=(ctx:Ctx,value:string,label:string)=>ctx.lang?statusAr[value]||quoteAr[value]||label:label;
const when=(ctx:Ctx,iso:string|null|undefined)=>iso?new Date(iso).toLocaleString(ctx.lang?'ar-EG':'en-GB',{timeZone:'Africa/Cairo'}):'—';
const qs=(o:Record<string,string|null|undefined>)=>{const p=new URLSearchParams();Object.entries(o).forEach(([k,v])=>{if(v)p.set(k,v);});return p.toString();};

function Filters({ctx,children,onSubmit}:{ctx:Ctx;children:React.ReactNode;onSubmit?:()=>void}){return <form className="adm-filters" role="search" aria-label={ctx.t('Filters','عوامل التصفية')} onSubmit={e=>{e.preventDefault();onSubmit?.();}}>{children}</form>;}
function Select({ctx,label,param,options}:{ctx:Ctx;label:string;param:string;options:[string,string][]}){return <label className="adm-field">{label}<select value={ctx.search.get(param)||''} onChange={e=>ctx.setParams({[param]:e.target.value||null})}><option value="">{ctx.t('All','الكل')}</option>{options.map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>;}
function SearchBox({ctx,param='q',label}:{ctx:Ctx;param?:string;label:string}){
 const [v,setV]=useState(ctx.search.get(param)||'');
 // Typing does not add history entries; pressing Enter does (one entry per search).
 return <label className="adm-field">{label}<input type="search" value={v} onChange={e=>setV(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();ctx.setParams({[param]:v.trim()||null});}}} onBlur={()=>{if((ctx.search.get(param)||'')!==v.trim())ctx.setParams({[param]:v.trim()||null});}}/></label>;
}

// --- Overview: KPI numbers (matrix ADM-02). Each shows its definition, period and time; a failed one shows no number. ---
type Sec={error:boolean;definition?:string;period?:string;as_of?:string;message?:string};
type Kpis={error:boolean;requests_per_stage:Sec&{total:number;stages:{value:string;label:string;count:number}[];quote_stages:{value:string;label:string;count:number}[]};time_to_first_reply:Sec&{median_hours:number|null;replied:number;waiting:number};win_rate_by_source:Sec&{sources:{source:string;total:number;won:number;lost:number;rate:number|null}[]};stale:Sec&{count:number;days:number}};
// The card body is a function, so it only runs when the section is good, and a field that is missing or the wrong
// shape is caught here: the card shows its own error and the rest of the page keeps working.
function Card({ctx,title,sec,children}:{ctx:Ctx;title:string;sec:Sec|undefined|null;children:()=>React.ReactNode}){
 const failed=<p className="adm-fail" role="alert">{ctx.t('This number could not be loaded.','تعذّر تحميل هذا الرقم.')}</p>;
 return <section className="adm-card" aria-label={title}><h2>{title}</h2>{!sec||sec.error?failed:<Boundary ctx={ctx} compact resetKey={sec}><Part render={children}/><p className="adm-def">{sec.definition} <em>{sec.period}</em>{sec.as_of&&<> · <time dateTime={sec.as_of}>{when(ctx,sec.as_of)}</time></>}</p></Boundary>}</section>;
}
export function Overview({ctx}:{ctx:Ctx}){
 const {t,num}=ctx;
 const [api,retry]=useApi<Kpis>(ctx.authed,'/api/v1/admin/kpis/',t);
 return <PageFrame ctx={ctx} title={t('Overview','نظرة عامة')} crumbs={[{label:'Flowly'},{label:t('Overview','نظرة عامة')}]} actions={<button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button>}>
  <Query api={api} ctx={ctx} retry={retry}>{k=><div className="adm-grid">
   <Card ctx={ctx} title={t('Requests per stage','الطلبات حسب المرحلة')} sec={k.requests_per_stage}>{()=><>
    <table className="adm-table"><caption className="adm-sr">{t('Requests per stage','الطلبات حسب المرحلة')}</caption><thead><tr><th scope="col">{t('Stage','المرحلة')}</th><th scope="col">{t('Requests','الطلبات')}</th></tr></thead><tbody>{k.requests_per_stage.stages?.map(s=><tr key={s.value}><th scope="row">{stageLabel(ctx,s.value,s.label)}</th><td><span className="adm-bar" style={{inlineSize:(k.requests_per_stage.total?Math.round(s.count*100/k.requests_per_stage.total):0)+'%'}} aria-hidden="true"/> {num(s.count)}</td></tr>)}</tbody></table>
   </>}</Card>
   <Card ctx={ctx} title={t('Time to first reply','زمن أول رد')} sec={k.time_to_first_reply}>{()=><>
    <p className="adm-big">{k.time_to_first_reply.median_hours===null?<span>{t('No replies yet','لا ردود بعد')}</span>:<>{num(k.time_to_first_reply.median_hours)} <small>{t('hours (median)','ساعة (وسيط)')}</small></>}</p>
    <p>{num(k.time_to_first_reply.replied)} {t('answered','تم الرد')} · {num(k.time_to_first_reply.waiting)} {t('waiting','بالانتظار')}</p>
   </>}</Card>
   <Card ctx={ctx} title={t('Win rate per source','نسبة الفوز حسب المصدر')} sec={k.win_rate_by_source}>{()=><>
    {k.win_rate_by_source.sources?.length?<table className="adm-table"><thead><tr><th scope="col">{t('Source','المصدر')}</th><th scope="col">{t('Requests','الطلبات')}</th><th scope="col">{t('Won / lost','فوز / خسارة')}</th><th scope="col">{t('Rate','النسبة')}</th></tr></thead><tbody>{k.win_rate_by_source.sources.map(s=><tr key={s.source}><th scope="row"><bdi dir="ltr">{s.source}</bdi></th><td>{num(s.total)}</td><td>{num(s.won)} / {num(s.lost)}</td><td>{s.rate===null?t('not decided','لم يُحسم'):num(s.rate)+'%'}</td></tr>)}</tbody></table>:<p>{t('No requests yet.','لا طلبات بعد.')}</p>}
   </>}</Card>
   <Card ctx={ctx} title={t('Stale requests','طلبات متوقفة')} sec={k.stale}>{()=><>
    <p className="adm-big">{num(k.stale.count)} <small>{t('open, unchanged for '+k.stale.days+' days','مفتوحة بلا تغيير منذ '+num(k.stale.days)+' أيام')}</small></p>
    <a href="/admin/leads" onClick={e=>go(e,ctx,'/admin/leads')}>{t('Open the leads','افتح الطلبات')}</a>
   </>}</Card>
  </div>}</Query>
 </PageFrame>;
}

// --- Leads ---------------------------------------------------------------------------------------------------------
type Lead={reference:string;name:string;organization:string;email:string;status:string;created_at:string;quote_status?:string;source?:string;next_follow_up?:string|null;first_reply_at?:string|null};
type LegacyRow=Lead&{details:string;kind:string;audience:string;internal_note:string;date:string|null;time:string|null};
type Detail={reference:string;kind:string;audience:string;name:string;email:string;organization:string;details:Record<string,unknown>;status:string;internal_note:string;created_at:string;assigned_to:string|null;appointment:{date:string;time:string;status:string}|null;events:{event_type:string;status:string|null;actor:string|null;created_at:string}[]};
const PAGE=20;
export function Leads({ctx}:{ctx:Ctx}){
 const {t,search}=ctx;
 const page=Math.max(1,Number(search.get('page'))||1);
 const q=search.get('q')||'',status=search.get('status')||'',quote=search.get('quote_status')||'',ordering=search.get('ordering')||'-created_at',ref=search.get('ref')||'';
 const url='/api/v1/admin/leads/?'+qs({search:q,status,quote_status:quote,ordering,page:String(page),page_size:String(PAGE)});
 // Until the new list route is deployed (404), fall back to the list the old console used, filtered here in the browser.
 const legacy=async():Promise<Page<Lead>|null>=>{const r=await ctx.authed('/api/admin/requests');if(!r.ok)return null;const d=await r.json() as {requests:LegacyRow[]};const all=d.requests.filter(x=>(!status||x.status===status)&&(!q||[x.reference,x.name,x.organization,x.email,x.kind].join(' ').toLowerCase().includes(q.toLowerCase())));return {count:all.length,page,total_pages:Math.max(1,Math.ceil(all.length/PAGE)),results:all.slice((page-1)*PAGE,page*PAGE)};};
 const [api,retry]=useApi<Page<Lead>>(ctx.authed,url,t,legacy);
 const readOnly=ctx.role==='viewer';
 async function exportCsv(){const r=await ctx.authed('/api/admin/requests');if(!r.ok)return;const rows=(await r.json() as {requests:LegacyRow[]}).requests;const columns=['reference','created_at','kind','audience','name','email','organization','status','date','time','details','internal_note'] as const;const safe=(x:unknown)=>{let s=String(x??'');if(/^[\s]*[=+@\-\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};const csv='\uFEFF'+[columns.join(','),...rows.map(x=>columns.map(k=>safe(x[k])).join(','))].join('\r\n');const a=document.createElement('a'),u=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));a.href=u;a.download='Flowly-requests.csv';a.click();URL.revokeObjectURL(u);}
 const sortHref=(field:string)=>ordering===field?'-'+field:field;
 return <PageFrame ctx={ctx} title={t('Leads','الطلبات')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('Leads','الطلبات')}]} actions={<><button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button><button className="adm-btn" onClick={()=>void exportCsv()}><Download size={15} aria-hidden="true"/> {t('Export CSV','تصدير CSV')}</button></>}>
  <Filters ctx={ctx}>
   <SearchBox ctx={ctx} label={t('Search requests','ابحث في الطلبات')}/>
   <Select ctx={ctx} label={t('Status','الحالة')} param="status" options={statuses.map(([v,l])=>[v,ctx.lang?statusAr[v]:l])}/>
   <Select ctx={ctx} label={t('Quote','العرض')} param="quote_status" options={Object.keys(quoteAr).map(v=>[v,ctx.lang?quoteAr[v]:v])}/>
  </Filters>
  <div className={'adm-split'+(ref?' has-detail':'')}>
   <div>
    <Query api={api} ctx={ctx} retry={retry} isEmpty={d=>d.results.length===0} empty={<Empty ctx={ctx} title={t('No matching requests.','لا توجد طلبات مطابقة.')}>{t('Change or clear the filters.','غيّر عوامل التصفية أو أزلها.')}</Empty>}>{d=><>
     <table className="adm-table adm-leads"><caption className="adm-sr">{t('Requests','الطلبات')}</caption><thead><tr><th scope="col">{t('Request','الطلب')}</th><th scope="col"><button type="button" className="adm-linkbtn" onClick={()=>ctx.setParams({ordering:sortHref('created_at')})}>{t('Created','التاريخ')}{ordering==='created_at'?' ↑':ordering==='-created_at'?' ↓':''}</button></th><th scope="col">{t('Status','الحالة')}</th><th scope="col">{t('Quote','العرض')}</th></tr></thead>
      <tbody>{d.results.map(r=><tr key={r.reference} className={ref===r.reference?'active':''}><th scope="row"><a href={'/admin/leads?'+qs({ref:r.reference})} onClick={e=>{go(e,ctx,'/admin/leads?'+qs({...Object.fromEntries(search),ref:r.reference}));}}><strong>{r.organization||r.name}</strong><small><bdi dir="ltr">{r.reference}</bdi></small></a></th><td>{when(ctx,r.created_at)}</td><td><span className="adm-pill">{ctx.lang?statusAr[r.status]||r.status:statuses.find(s=>s[0]===r.status)?.[1]||r.status}</span></td><td>{r.quote_status?(ctx.lang?quoteAr[r.quote_status]:r.quote_status):'—'}</td></tr>)}</tbody></table>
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
   <tbody>{d.results.map(m=><tr key={m.uuid}><th scope="row"><strong>{m.full_name||'—'}</strong><small><bdi dir="ltr">{m.email}</bdi></small></th><td>{ctx.lang?roleAr[m.role]||m.role:m.role}{!m.is_active&&<> · {t('inactive','غير نشط')}</>}</td><td>{m.mfa_enabled?t('On','مفعّل'):t('Off','غير مفعّل')}</td><td>{when(ctx,m.last_login)}</td></tr>)}</tbody></table>
   <Pager ctx={ctx} page={d.page} pages={d.total_pages} count={d.count}/>
  </>}</Query>
 </PageFrame>;
}

// --- Audit ---------------------------------------------------------------------------------------------------------
type Entry={id:number;time:string;actor_label:string;actor_role:string;action:string;action_label:string;target_type:string;target_id:string;result:string;reason:string};
export function Audit({ctx}:{ctx:Ctx}){
 const {t,search}=ctx;const page=Math.max(1,Number(search.get('page'))||1);
 const url='/api/v1/admin/audit/?'+qs({search:search.get('q'),action:search.get('action'),result:search.get('result'),request:search.get('request'),actor:search.get('actor'),time_from:search.get('from'),time_to:search.get('to'),page:String(page)});
 const [api,retry]=useApi<Page<Entry>>(ctx.authed,url,t);
 const label=(e:Entry)=>{const parts=e.action_label.split(' / ');return ctx.lang&&parts[1]?parts[1]:parts[0];};
 return <PageFrame ctx={ctx} title={t('Audit','التدقيق')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('Audit','التدقيق')}]} actions={<button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button>}>
  <Filters ctx={ctx}><SearchBox ctx={ctx} label={t('Search','بحث')}/><SearchBox ctx={ctx} param="request" label={t('Request reference','رقم الطلب')}/><SearchBox ctx={ctx} param="actor" label={t('Actor email','بريد المنفّذ')}/><Select ctx={ctx} label={t('Action','الإجراء')} param="action" options={auditActions.map(a=>[a,a])}/><Select ctx={ctx} label={t('Result','النتيجة')} param="result" options={[['success',t('Success','نجاح')],['denied',t('Denied','مرفوض')],['failed',t('Failed','فشل')]]}/></Filters>
  <Query api={api} ctx={ctx} retry={retry} isEmpty={d=>d.results.length===0} empty={<Empty ctx={ctx} title={t('No audit entries match.','لا سجلات مطابقة.')}/>}>{d=><>
   <table className="adm-table"><caption className="adm-sr">{t('Audit log','سجل التدقيق')}</caption><thead><tr><th scope="col">{t('Time','الوقت')}</th><th scope="col">{t('Actor','المنفّذ')}</th><th scope="col">{t('Action','الإجراء')}</th><th scope="col">{t('Target','الهدف')}</th><th scope="col">{t('Result','النتيجة')}</th></tr></thead>
   <tbody>{d.results.map(e=><tr key={e.id}><th scope="row">{when(ctx,e.time)}</th><td><bdi dir="ltr">{e.actor_label||'—'}</bdi></td><td>{label(e)}</td><td><bdi dir="ltr">{e.target_type} {e.target_id}</bdi></td><td>{e.result}{e.reason&&<small>{e.reason}</small>}</td></tr>)}</tbody></table>
   <Pager ctx={ctx} page={d.page} pages={d.total_pages} count={d.count}/>
  </>}</Query>
 </PageFrame>;
}

// --- Security, settings, engines (read only) -----------------------------------------------------------------------
type Sec2=Sec&Record<string,unknown>;
type Security={error:boolean;rules:Sec2&{require_staff_mfa:boolean;shared_admin_token_allowed:boolean;lockout_attempts:number;lockout_seconds:number};mfa:Sec2&{team_total:number;enrolled:number;not_enrolled:number};last_24_hours:Sec2&{failed_sign_ins:number;sign_in_locks:number;access_denied:number;mfa_resets:number}};
export function Security({ctx}:{ctx:Ctx}){
 const {t,num}=ctx;const [api,retry]=useApi<Security>(ctx.authed,'/api/v1/admin/security/',t);
 const yes=(b:boolean)=>b?t('On','مفعّل'):t('Off','غير مفعّل');
 return <PageFrame ctx={ctx} title={t('Security (two-step verification)','الأمان (التحقق بخطوتين)')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('Security','الأمان')}]} actions={<><button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button><a className="adm-btn" href="/account/mfa/enroll/">{t('Set up two-step verification','فعّل التحقق بخطوتين')}</a></>}>
  <Query api={api} ctx={ctx} retry={retry}>{s=><div className="adm-grid">
   <Card ctx={ctx} title={t('Rules','القواعد')} sec={s.rules}>{()=><><dl className="adm-dl"><dt>{t('Two-step required for the team','التحقق بخطوتين إلزامي')}</dt><dd>{yes(s.rules.require_staff_mfa)}</dd><dt>{t('Shared admin token allowed','رمز الإدارة المشترك مسموح')}</dt><dd>{yes(s.rules.shared_admin_token_allowed)}</dd><dt>{t('Sign-in lock after','قفل الدخول بعد')}</dt><dd>{num(s.rules.lockout_attempts)} {t('failed tries','محاولات فاشلة')}</dd></dl></>}</Card>
   <Card ctx={ctx} title={t('Two-step coverage','تغطية التحقق بخطوتين')} sec={s.mfa}>{()=><><p className="adm-big">{num(s.mfa.enrolled)} / {num(s.mfa.team_total)}</p><p>{num(s.mfa.not_enrolled)} {t('not set up','لم يفعّلوه')} · <a href="/admin/team?mfa=false" onClick={e=>go(e,ctx,'/admin/team?mfa=false')}>{t('Show them','اعرضهم')}</a></p></>}</Card>
   <Card ctx={ctx} title={t('Last 24 hours','آخر ٢٤ ساعة')} sec={s.last_24_hours}>{()=><><dl className="adm-dl"><dt>{t('Failed sign-ins','دخول فاشل')}</dt><dd>{num(s.last_24_hours.failed_sign_ins)}</dd><dt>{t('Sign-in locks','قفل الدخول')}</dt><dd>{num(s.last_24_hours.sign_in_locks)}</dd><dt>{t('Access denied','رفض وصول')}</dt><dd>{num(s.last_24_hours.access_denied)}</dd><dt>{t('Two-step resets','إعادة تعيين التحقق')}</dt><dd>{num(s.last_24_hours.mfa_resets)}</dd></dl></>}</Card>
  </div>}</Query>
 </PageFrame>;
}
type SettingsData={error:boolean;settings:Sec2&{assistant_enabled:boolean;intake_enabled:boolean;booking_weekdays:number[];slot_times:string[];booking_horizon_days:number;blocked_days:{date:string;reason:string}[];mail:string;updated_at:string|null;updated_by:string|null}};
export function SettingsPage({ctx}:{ctx:Ctx}){
 const {t,num}=ctx;const [api,retry]=useApi<SettingsData>(ctx.authed,'/api/v1/admin/settings/',t);
 const on=(b:boolean)=>b?t('On','مفعّل'):t('Off','غير مفعّل');
 const days=ctx.lang?['الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت','الأحد']:['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
 return <PageFrame ctx={ctx} title={t('Settings','الإعدادات')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('Settings','الإعدادات')}]} actions={<button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button>}>
  <Notice kind="info" title={t('Read only here.','للقراءة فقط هنا.')}>{t('Change settings in the Django admin for now.','غيّر الإعدادات من لوحة Django حاليًا.')}</Notice>
  <Query api={api} ctx={ctx} retry={retry}>{d=>{const s=d.settings;return <Card ctx={ctx} title={t('Booking and switches','الحجز والمفاتيح')} sec={s}>{()=><><dl className="adm-dl"><dt>{t('New requests','الطلبات الجديدة')}</dt><dd>{on(s.intake_enabled)}</dd><dt>{t('Assistant','المساعد')}</dt><dd>{on(s.assistant_enabled)}</dd><dt>{t('Booking days','أيام الحجز')}</dt><dd>{s.booking_weekdays.map(n=>days[n]).join(', ')}</dd><dt>{t('Time slots (Cairo)','المواعيد (القاهرة)')}</dt><dd><bdi dir="ltr">{s.slot_times.join(' · ')}</bdi></dd><dt>{t('How far ahead','كم يوم مقدّمًا')}</dt><dd>{num(s.booking_horizon_days)}</dd><dt>{t('Blocked days','أيام محجوبة')}</dt><dd>{s.blocked_days.length?s.blocked_days.map(b=>b.date).join(', '):t('None','لا يوجد')}</dd><dt>{t('Last changed','آخر تعديل')}</dt><dd>{when(ctx,s.updated_at)}{s.updated_by&&<> · <bdi dir="ltr">{s.updated_by}</bdi></>}</dd></dl></>}</Card>;}}</Query>
 </PageFrame>;
}
type Engines={error:boolean;engines:{name:string;description:string;version:string;enabled:boolean;health:{last_ok_at:string|null;last_error:string|null}}[]|null;message?:string};
export function EnginesPage({ctx}:{ctx:Ctx}){
 const {t}=ctx;const [api,retry]=useApi<Engines>(ctx.authed,'/api/v1/admin/engines/',t);
 return <PageFrame ctx={ctx} title={t('Engines','المحرّكات')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('Engines','المحرّكات')}]} actions={<button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button>}>
  <Query api={api} ctx={ctx} retry={retry} isEmpty={d=>d.error||!d.engines}>{d=><table className="adm-table"><caption className="adm-sr">{t('Engines','المحرّكات')}</caption><thead><tr><th scope="col">{t('Module','الوحدة')}</th><th scope="col">{t('Switched','التشغيل')}</th><th scope="col">{t('Health','الحالة')}</th></tr></thead><tbody>{d.engines?.map(e=><tr key={e.name}><th scope="row"><strong>{e.description}</strong><small><bdi dir="ltr">{e.name}</bdi></small></th><td>{e.enabled?t('On','مفعّل'):t('Off','متوقف')}</td><td>{e.health.last_error?<span className="adm-fail">{t('Problem','مشكلة')}: {e.health.last_error}</span>:t('Working','يعمل')}</td></tr>)}</tbody></table>}</Query>
 </PageFrame>;
}
export function AiPage({ctx}:{ctx:Ctx}){
 const {t}=ctx;
 return <PageFrame ctx={ctx} title={t('AI assistant','المساعد الذكي')} crumbs={[{label:'Flowly',href:'/admin'},{label:t('AI','الذكاء')}]}>
  <Empty ctx={ctx} title={t('Not available yet.','غير متاح بعد.')}>{t('The admin AI (read tools first, then confirmed changes) has no backend yet. Nothing is shown here until it exists.','المساعد الذكي للإدارة (أدوات قراءة أولًا ثم تغييرات بتأكيد) لا يملك خدمة بعد. لن يظهر شيء هنا حتى توجد.')}</Empty>
 </PageFrame>;
}
export function NotFound({ctx}:{ctx:Ctx}){return <PageFrame ctx={ctx} title={ctx.t('Page not found','الصفحة غير موجودة')} crumbs={[{label:'Flowly',href:'/admin'}]}><Empty ctx={ctx} title={ctx.t('There is no such admin page.','لا توجد صفحة بهذا الاسم.')}><a href="/admin" onClick={e=>go(e,ctx,'/admin')}>{ctx.t('Back to overview','العودة للنظرة العامة')}</a></Empty></PageFrame>;}
export {Forbidden,Skeleton};
