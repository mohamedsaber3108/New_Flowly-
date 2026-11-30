'use client';
// Overview: six KPI cards from /api/v1/admin/kpis/ (FLW-ADM-03, matrix ADM-02). Each card shows its number, the
// definition, period, source and update time. A chart always has a table alternative (the toggle). A section that failed
// shows an error and no number, never 0 (ADM-06). Charts are recharts bars, loaded on demand.
import React,{Suspense,useState} from 'react';
import {Boundary,PageFrame,Part,Query,Skeleton,go,useApi,when,type Ctx} from './frame';
import {stageLabel} from './labels';
import {reducedMotion,tokenMs,useTick} from './motion';
import type {Point} from './KpiChart';

const KpiChart=React.lazy(()=>import('./KpiChart'));
type Sec={error:boolean;definition?:string;period?:string;as_of?:string;message?:string};
type Count={value:string;label:string;count:number};
type Kpis={error:boolean;requests_per_stage:Sec&{total:number;stages:Count[];quote_stages:Count[]};time_to_first_reply:Sec&{median_hours:number|null;replied:number;waiting:number};win_rate_by_source:Sec&{sources:{source:string;total:number;won:number;lost:number;rate:number|null}[]};stale:Sec&{count:number;days:number}};

function Tick({ctx,value}:{ctx:Ctx;value:number|null}){const v=useTick(value);return <>{v===null?'—':ctx.num(v)}</>;}

function KpiCard({ctx,title,sec,source,chart,unit,table,children}:{ctx:Ctx;title:string;sec:Sec|undefined|null;source:string;chart?:()=>Point[];unit?:string;table?:()=>React.ReactNode;children:()=>React.ReactNode}){
 const {t}=ctx;
 const [view,setView]=useState<'chart'|'table'>('chart');
 const ok=!!sec&&!sec.error;
 return <section className="adm-card adm-kpi" aria-label={title}>
  <div className="adm-kpi-head"><h2>{title}</h2>{ok&&chart&&table&&<button type="button" className="adm-btn" aria-pressed={view==='table'} onClick={()=>setView(v=>v==='chart'?'table':'chart')}>{view==='table'?t('View chart','عرض الرسم'):t('View table','عرض الجدول')}</button>}</div>
  {!ok?<p className="adm-fail" role="alert">{t('This number could not be loaded.','تعذّر تحميل هذا الرقم.')}</p>
  :<Boundary ctx={ctx} compact resetKey={sec}>
   <Part render={()=><>
    {children()}
    {chart&&table&&(view==='table'?table():<Suspense fallback={<Skeleton rows={2}/>}><KpiChart data={chart()} label={title} rtl={!!ctx.lang} animate={!reducedMotion()} ms={tokenMs('--usam-motion-duration-chart-draw')} unit={unit}/></Suspense>)}
    <p className="adm-def">{sec.definition} <em>{sec.period}</em> · {t('Source','المصدر')}: {source}{sec.as_of&&<> · {t('Updated','تحديث')} <time dateTime={sec.as_of}>{when(ctx,sec.as_of)}</time></>}</p>
   </>}/>
  </Boundary>}
 </section>;
}

function CountTable({ctx,caption,rows,total}:{ctx:Ctx;caption:string;rows:Count[];total?:number}){
 const {t,num}=ctx;
 return <table className="adm-table"><caption className="adm-sr">{caption}</caption><thead><tr><th scope="col">{t('Stage','المرحلة')}</th><th scope="col">{t('Requests','الطلبات')}</th></tr></thead><tbody>{rows.map(s=><tr key={s.value}><th scope="row">{stageLabel(ctx.lang,s.value,s.label)}</th><td>{total?<span className="adm-bar" style={{inlineSize:Math.round(s.count*100/total)+'%'}} aria-hidden="true"/>:null} {num(s.count)}</td></tr>)}</tbody></table>;
}

export function Overview({ctx}:{ctx:Ctx}){
 const {t,num}=ctx;
 const [api,retry]=useApi<Kpis>(ctx.authed,'/api/v1/admin/kpis/',t);
 return <PageFrame ctx={ctx} title={t('Overview','نظرة عامة')} crumbs={[{label:'Flowly'},{label:t('Overview','نظرة عامة')}]} actions={<button className="adm-btn" onClick={retry}>{t('Refresh','تحديث')}</button>}>
  <Query api={api} ctx={ctx} retry={retry}>{k=>{
   const rps=k.requests_per_stage,tfr=k.time_to_first_reply,win=k.win_rate_by_source,stale=k.stale;
   return <div className="adm-grid adm-kpis">
    <KpiCard ctx={ctx} title={t('All requests','كل الطلبات')} sec={rps} source={t('requests table','جدول الطلبات')}>{()=><p className="adm-big"><Tick ctx={ctx} value={rps.total}/></p>}</KpiCard>
    <KpiCard ctx={ctx} title={t('Requests per stage','الطلبات حسب المرحلة')} sec={rps} source={t('requests table','جدول الطلبات')} chart={()=>rps.stages.map(s=>({name:stageLabel(ctx.lang,s.value,s.label),value:s.count}))} table={()=><CountTable ctx={ctx} caption={t('Requests per stage','الطلبات حسب المرحلة')} rows={rps.stages} total={rps.total}/>}>{()=><></>}</KpiCard>
    <KpiCard ctx={ctx} title={t('Quote stages','مراحل العروض')} sec={rps} source={t('requests table','جدول الطلبات')} chart={rps?.quote_stages?.length?()=>rps.quote_stages.map(s=>({name:stageLabel(ctx.lang,s.value,s.label),value:s.count})):undefined} table={()=><CountTable ctx={ctx} caption={t('Quote stages','مراحل العروض')} rows={rps.quote_stages}/>}>{()=>rps.quote_stages.length?null:<p>{t('No quotes yet.','لا عروض بعد.')}</p>}</KpiCard>
    <KpiCard ctx={ctx} title={t('Time to first reply','زمن أول رد')} sec={tfr} source={t('request history','سجل الطلبات')}>{()=><>
     <p className="adm-big">{tfr.median_hours===null?<span>{t('No replies yet','لا ردود بعد')}</span>:<><Tick ctx={ctx} value={tfr.median_hours}/> <small>{t('hours (median)','ساعة (وسيط)')}</small></>}</p>
     <p>{num(tfr.replied)} {t('answered','تم الرد')} · {num(tfr.waiting)} {t('waiting','بالانتظار')}</p>
    </>}</KpiCard>
    <KpiCard ctx={ctx} title={t('Win rate per source','نسبة الفوز حسب المصدر')} sec={win} source={t('requests and quotes','الطلبات والعروض')} unit="%" chart={()=>win.sources.map(s=>({name:s.source,value:s.rate}))} table={()=><table className="adm-table"><caption className="adm-sr">{t('Win rate per source','نسبة الفوز حسب المصدر')}</caption><thead><tr><th scope="col">{t('Source','المصدر')}</th><th scope="col">{t('Requests','الطلبات')}</th><th scope="col">{t('Won / lost','فوز / خسارة')}</th><th scope="col">{t('Rate','النسبة')}</th></tr></thead><tbody>{win.sources.map(s=><tr key={s.source}><th scope="row"><bdi dir="ltr">{s.source}</bdi></th><td>{num(s.total)}</td><td>{num(s.won)} / {num(s.lost)}</td><td>{s.rate===null?t('not decided','لم يُحسم'):num(s.rate)+'%'}</td></tr>)}</tbody></table>}>{()=>win.sources.length?<p>{win.sources.some(s=>s.rate===null)?t('A source with no decided request shows no rate.','مصدر بلا طلب محسوم لا تظهر له نسبة.'):t('Percent of decided requests that were won.','نسبة الطلبات المحسومة التي فزنا بها.')}</p>:<p>{t('No requests yet.','لا طلبات بعد.')}</p>}</KpiCard>
    <KpiCard ctx={ctx} title={t('Stale requests','طلبات متوقفة')} sec={stale} source={t('requests table','جدول الطلبات')}>{()=><>
     <p className="adm-big"><Tick ctx={ctx} value={stale.count}/> <small>{t('open, unchanged for '+stale.days+' days','مفتوحة بلا تغيير منذ '+num(stale.days)+' أيام')}</small></p>
     <a href="/admin/leads" onClick={e=>go(e,ctx,'/admin/leads')}>{t('Open the leads','افتح الطلبات')}</a>
    </>}</KpiCard>
   </div>;
  }}</Query>
 </PageFrame>;
}
