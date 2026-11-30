'use client';
// Pipeline lanes for the leads page (FLW-UI-02). One lane per real lead status, in the pipeline order, and one card per
// request from the same list the table reads (/api/v1/admin/leads/). Nothing is invented: a lane's number is the count
// of the cards it shows, an empty lane says so, and when the list holds more rows than were loaded the page says that
// too. Read only: a card opens the same detail panel as a table row. Motion is CSS only (see admin.css).
import React from 'react';
import {go,when,type Ctx} from './frame';
import {quoteAr,statusAr,statuses} from './labels';
import type {Lead} from './LeadsTable';

export default function LeadsLanes({ctx,rows,total,activeRef}:{ctx:Ctx;rows:Lead[];total:number;activeRef:string}){
 const {t,num}=ctx;
 const known=new Set(statuses.map(s=>s[0]));
 // A status the page does not know (a newer server) still shows, in its own lane, so no request disappears.
 const extra=Array.from(new Set(rows.map(r=>r.status).filter(s=>!known.has(s))));
 const lanes:[string,string][]=[...statuses.map(([v,l])=>[v,ctx.lang?statusAr[v]:l] as [string,string]),...extra.map(v=>[v,v] as [string,string])];
 const href=(r:Lead)=>'/admin/leads?'+new URLSearchParams({...Object.fromEntries(ctx.search),ref:r.reference}).toString();
 return <div>
  {total>rows.length&&<p className="adm-note" role="status">{t(`Showing the newest ${num(rows.length)} of ${num(total)} requests. Use the filters to narrow the list.`,`يُعرض أحدث ${num(rows.length)} من ${num(total)} طلبًا. استخدم عوامل التصفية لتضييق القائمة.`)}</p>}
  {/* The lanes scroll sideways, so keyboard users need a stop on the region (axe scrollable-region-focusable). */}
  {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
  <div className="adm-lanes" role="region" tabIndex={0} aria-label={t('Pipeline lanes, one per status','مسارات الطلبات، مسار لكل حالة')}>
   {lanes.map(([value,label])=>{
    const cards=rows.filter(r=>r.status===value);
    return <section className="adm-lane" key={value} aria-labelledby={'adm-lane-'+value}>
     <h3 id={'adm-lane-'+value}><span>{label}</span><b>{num(cards.length)}</b></h3>
     {cards.length===0?<p className="adm-lane-empty">{t('No requests','لا توجد طلبات')}</p>
     :<ul>{cards.map(r=><li key={r.reference}><a className={'adm-card-lead'+(activeRef===r.reference?' active':'')} href={href(r)} aria-current={activeRef===r.reference?'true':undefined} onClick={e=>go(e,ctx,href(r))}>
       <strong>{r.organization||r.name}</strong>
       <small><bdi dir="ltr">{r.reference}</bdi></small>
       <small>{when(ctx,r.created_at)}</small>
       {r.quote_status&&r.quote_status!=='none'&&<small>{ctx.lang?quoteAr[r.quote_status]||r.quote_status:r.quote_status}</small>}
      </a></li>)}</ul>}
    </section>;
   })}
  </div>
 </div>;
}
