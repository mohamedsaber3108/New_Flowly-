'use client';
// The web admin shell at /admin/* (FLW-ADM-02): sign-in, sidebar, top bar, section router, command palette.
// Hiding a section for a role is cosmetic; the server checks every call.
import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Bot,Cpu,Inbox,LayoutDashboard,LogOut,Menu,Moon,PanelLeft,PanelLeftClose,ScrollText,Search,Settings,ShieldCheck,Sun,Users,X} from 'lucide-react';
import UsamLogo from '../UsamLogo';
import {Flowmark} from '../FlowlyApp';
import {useStaffSession,type Role,type Session} from './session';
import {Boundary,Forbidden,go,Notice,type Ctx} from './frame';
import {AiPage,Audit,EnginesPage,Leads,NotFound,Overview,SettingsPage,Security,Team} from './pages';

type Section={id:string;path:string;icon:React.ElementType;roles:Role[];en:string;ar:string;render:(ctx:Ctx)=>React.ReactNode};
const ALL:Role[]=['owner','staff','viewer'];
const SECTIONS:Section[]=[
 {id:'overview',path:'/admin',icon:LayoutDashboard,roles:ALL,en:'Overview',ar:'نظرة عامة',render:c=><Overview ctx={c}/>},
 {id:'leads',path:'/admin/leads',icon:Inbox,roles:ALL,en:'Leads',ar:'الطلبات',render:c=><Leads ctx={c}/>},
 {id:'team',path:'/admin/team',icon:Users,roles:ALL,en:'Team and roles',ar:'الفريق والأدوار',render:c=><Team ctx={c}/>},
 {id:'audit',path:'/admin/audit',icon:ScrollText,roles:['owner'],en:'Audit',ar:'التدقيق',render:c=><Audit ctx={c}/>},
 {id:'security',path:'/admin/security',icon:ShieldCheck,roles:['owner'],en:'Security',ar:'الأمان',render:c=><Security ctx={c}/>},
 {id:'settings',path:'/admin/settings',icon:Settings,roles:ALL,en:'Settings',ar:'الإعدادات',render:c=><SettingsPage ctx={c}/>},
 {id:'engines',path:'/admin/engines',icon:Cpu,roles:ALL,en:'Engines',ar:'المحرّكات',render:c=><EnginesPage ctx={c}/>},
 {id:'ai',path:'/admin/ai',icon:Bot,roles:['owner'],en:'AI',ar:'الذكاء الاصطناعي',render:c=><AiPage ctx={c}/>},
];
const REFERENCE=/^FLW-\d{8}-[A-Z0-9]{8}$/i;
const norm=(p:string)=>p.replace(/\/$/,'')||'/';

function useRoute(initialPath:string){
 const [loc,setLoc]=useState({path:norm(initialPath),search:''});
 useEffect(()=>{const read=()=>setLoc({path:norm(location.pathname),search:location.search});read();window.addEventListener('popstate',read);return()=>window.removeEventListener('popstate',read);},[]);
 // Each section and each filter change is a history entry (push), so Back goes to the one before.
 const navigate=useCallback((href:string,replace=false)=>{const u=new URL(href,location.origin);if(replace)history.replaceState(null,'',u.pathname+u.search);else if(u.pathname+u.search!==location.pathname+location.search)history.pushState(null,'',u.pathname+u.search);setLoc({path:norm(u.pathname),search:u.search});window.scrollTo({top:0});},[]);
 return {loc,navigate};
}

// The environment badge comes from a build-time name, not from the hostname. Unknown or empty means PRODUCTION, so a production site is never shown as safe.
const ENV_NAME=(process.env.NEXT_PUBLIC_FLOWLY_ENV||'').trim().toUpperCase();
const ENV:'LOCAL'|'STAGING'|'PRODUCTION'=ENV_NAME==='LOCAL'||ENV_NAME==='STAGING'?ENV_NAME:'PRODUCTION';

export default function AdminApp({path}:{path:string}){
 const [lang,setLang]=useState(0);
 const [theme,setTheme]=useState<'light'|'dark'>('light');
 const [collapsed,setCollapsed]=useState(false),[sheet,setSheet]=useState(false),[palette,setPalette]=useState(false),[menu,setMenu]=useState(false);
 const t=(en:string,ar:string)=>lang?ar:en;
 // A value that is not a real number (NaN, null, a string from a broken answer) shows a dash, never "NaN" and never 0.
 const num=(n:number)=>typeof n==='number'&&Number.isFinite(n)?new Intl.NumberFormat(lang?'ar-EG':'en').format(n):'—';
 const session=useStaffSession(lang);
 const {loc,navigate}=useRoute(path);
 useEffect(()=>{try{setLang(localStorage.getItem('flowly-language')==='ar'?1:0);setCollapsed(localStorage.getItem('flowly-admin-sidebar')==='collapsed');}catch{/* private mode */}},[]);
 useEffect(()=>{document.documentElement.lang=lang?'ar':'en';document.documentElement.dir=lang?'rtl':'ltr';},[lang]);
 // The theme is saved per admin (by email), falling back to the site theme.
 const who=session.me?.email||'';
 useEffect(()=>{try{const saved=(who&&localStorage.getItem('flowly-admin-theme:'+who))||localStorage.getItem('flowly-theme');setTheme(saved==='dark'?'dark':'light');}catch{/* private mode */}},[who]);
 useEffect(()=>{document.documentElement.dataset.theme=theme;},[theme]);
 const toggleTheme=()=>{const next=theme==='dark'?'light':'dark';setTheme(next);try{if(who)localStorage.setItem('flowly-admin-theme:'+who,next);}catch{/* private mode */}};
 const toggleLang=()=>{const v=1-lang;setLang(v);try{localStorage.setItem('flowly-language',v?'ar':'en');}catch{/* private mode */}};
 const toggleCollapsed=()=>{const v=!collapsed;setCollapsed(v);try{localStorage.setItem('flowly-admin-sidebar',v?'collapsed':'open');}catch{/* private mode */}};

 const role=session.me?.role;
 const visible=useMemo(()=>SECTIONS.filter(s=>role&&s.roles.includes(role)),[role]);
 const search=useMemo(()=>new URLSearchParams(loc.search),[loc.search]);
 const section=SECTIONS.find(s=>s.path===loc.path);
 const setParams=useCallback((changes:Record<string,string|null>,resetPage=true)=>{const p=new URLSearchParams(location.search);if(resetPage)p.delete('page');Object.entries(changes).forEach(([k,v])=>{if(v===null||v==='')p.delete(k);else p.set(k,v);});const s=p.toString();navigate(location.pathname+(s?'?'+s:''));},[navigate]);
 const ctx:Ctx={lang,t,num,navigate,authed:session.authed,search,setParams,role:role||''};

 // Page title, and focus to the page heading after a section change (screen readers hear where they are).
 const first=useRef(true);
 useEffect(()=>{if(first.current){first.current=false;return;}document.getElementById('adm-main')?.focus({preventScroll:true});},[loc.path]);
 useEffect(()=>{document.title=(section?t(section.en,section.ar):t('Admin','الإدارة'))+' — Flowly';},[section,lang]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{setSheet(false);},[loc.path]);
 // Under 1024 px the sidebar is a sheet. While it is closed it is inert (not focusable, hidden from screen readers).
 const [narrow,setNarrow]=useState(false);
 useEffect(()=>{const mq=window.matchMedia('(max-width:1023px)');const read=()=>setNarrow(mq.matches);read();mq.addEventListener('change',read);return()=>mq.removeEventListener('change',read);},[]);
 // Closing the sheet by hand (button, scrim, Esc) puts focus back on the menu button that opened it.
 function closeSheet(){const was=!!document.querySelector('.adm.sheet-open');setSheet(false);if(was)setTimeout(()=>document.getElementById('adm-menu-btn')?.focus(),0);}
 useEffect(()=>{if(sheet&&narrow)document.querySelector<HTMLElement>('#adm-side nav a')?.focus();},[sheet,narrow]);
 // Ctrl/Cmd+K opens the palette from anywhere.
 useEffect(()=>{const onKey=(e:KeyboardEvent)=>{if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();setPalette(p=>!p);}else if(e.key==='Escape'){setMenu(false);closeSheet();}};document.addEventListener('keydown',onKey);return()=>document.removeEventListener('keydown',onKey);},[]);

 if(session.status==='checking')return <div className="adm adm-center" dir={lang?'rtl':'ltr'}><div className="adm-signin"><Flowmark className="adm-mark"/><div className="adm-skel" role="status" aria-busy="true"><span className="adm-sr">…</span><i style={{width:'60%'}}/><i style={{width:'80%'}}/></div></div></div>;
 if(session.status==='out')return <SignIn ctx={ctx} session={session} toggleLang={toggleLang}/>;

 const allowed=!section||visible.some(s=>s.id===section.id);
 return <div className={'adm'+(collapsed?' is-collapsed':'')+(sheet?' sheet-open':'')} dir={lang?'rtl':'ltr'} lang={lang?'ar':'en'}>
  <a className="skip-link" href="#adm-main">{t('Skip to content','انتقل للمحتوى')}</a>
  <aside className="adm-side" id="adm-side" inert={narrow&&!sheet} aria-label={t('Admin sections','أقسام الإدارة')}>
   <div className="adm-side-head"><button className="adm-icon adm-only-wide" onClick={toggleCollapsed} aria-label={collapsed?t('Expand the sidebar','وسّع الشريط الجانبي'):t('Collapse the sidebar','اطوِ الشريط الجانبي')} aria-expanded={!collapsed}>{collapsed?<PanelLeft size={18}/>:<PanelLeftClose size={18}/>}</button><button className="adm-icon adm-only-narrow" onClick={closeSheet} aria-label={t('Close the menu','أغلق القائمة')}><X size={18}/></button></div>
   <nav aria-label={t('Sections','الأقسام')}><ul>{visible.map(s=>{const Icon=s.icon;const current=section?.id===s.id;return <li key={s.id}><a href={s.path} className={current?'current':''} aria-current={current?'page':undefined} title={t(s.en,s.ar)} onClick={e=>go(e,ctx,s.path)}><Icon size={18} aria-hidden="true"/><span className="adm-label">{t(s.en,s.ar)}</span></a></li>;})}</ul></nav>
  </aside>
  {sheet&&<button className="adm-scrim" aria-label={t('Close the menu','أغلق القائمة')} onClick={closeSheet}/>}
  <div className="adm-body">
   <header className="adm-top">
    <button id="adm-menu-btn" className="adm-icon adm-only-narrow" onClick={()=>setSheet(true)} aria-label={t('Open the menu','افتح القائمة')} aria-controls="adm-side" aria-expanded={sheet}><Menu size={20}/></button>
    <a className="adm-brand" href="/admin" onClick={e=>go(e,ctx,'/admin')}><UsamLogo variant="nav" size={26}/><span>Flowly</span></a>
    <span className={'adm-env '+ENV.toLowerCase()} title={t('Environment','البيئة')}>{ENV}</span>
    <span className="adm-grow"/>
    <button className="adm-btn adm-palette-btn" onClick={()=>setPalette(true)} aria-keyshortcuts="Control+K Meta+K"><Search size={15} aria-hidden="true"/> <span className="adm-label-wide">{t('Search or jump','ابحث أو انتقل')}</span> <kbd>Ctrl K</kbd></button>
    <button className="adm-icon" onClick={toggleTheme} aria-label={theme==='dark'?t('Switch to light mode','الوضع الفاتح'):t('Switch to dark mode','الوضع الداكن')}>{theme==='dark'?<Sun size={18}/>:<Moon size={18}/>}</button>
    <button className="adm-btn" onClick={toggleLang} aria-label={lang?'EN, Switch to English':'عربي، التبديل للعربية'} lang={lang?'en':'ar'}>{lang?'EN':'عربي'}</button>
    <div className="adm-user">
     <button className="adm-btn" aria-haspopup="menu" aria-expanded={menu} onClick={()=>setMenu(!menu)}><bdi dir="ltr">{session.me?.email}</bdi></button>
     {menu&&<div className="adm-menu" role="menu"><p><bdi dir="ltr">{session.me?.email}</bdi><small>{session.me?.role}</small></p><button role="menuitem" className="adm-btn" onClick={()=>void session.signOut()}><LogOut size={15} aria-hidden="true"/> {t('End session','إنهاء الجلسة')}</button></div>}
    </div>
   </header>
   {session.expiring&&<Notice kind="warn" title={t('Your session ends in about '+Math.ceil(session.secondsLeft/60)+' minute(s) because of inactivity.','ستنتهي جلستك بعد حوالي '+num(Math.ceil(session.secondsLeft/60))+' دقيقة بسبب عدم النشاط.')} action={<button className="adm-btn" onClick={()=>void session.refreshSession()}>{t('Stay signed in','ابقَ مسجّلًا')}</button>}/>}
   <main id="adm-main" tabIndex={-1} key={loc.path}>
    <Boundary ctx={ctx} key={loc.path}>{!section?<NotFound ctx={ctx}/>:!allowed?<Forbidden ctx={ctx}/>:section.render(ctx)}</Boundary>
   </main>
  </div>
  {palette&&<Palette ctx={ctx} sections={visible} close={()=>setPalette(false)}/>}
 </div>;
}

// --- Sign-in (named account, two-step code) ------------------------------------------------
function SignIn({ctx,session,toggleLang}:{ctx:Ctx;session:Session;toggleLang:()=>void}){
 const {t,lang}=ctx;
 const [email,setEmail]=useState(''),[password,setPassword]=useState(''),[code,setCode]=useState(''),[needsCode,setNeedsCode]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const codeBox=useRef<HTMLInputElement>(null);
 useEffect(()=>{if(needsCode)codeBox.current?.focus();},[needsCode]);
 async function submit(e:React.FormEvent){e.preventDefault();setBusy(true);setError('');const r=await session.signIn(email,password,code);setBusy(false);if(r.needsCode)setNeedsCode(true);if(r.ok){setPassword('');setCode('');setNeedsCode(false);}else setError(r.message||'');}
 return <div className="adm adm-center" dir={lang?'rtl':'ltr'} lang={lang?'ar':'en'}>
  <main className="adm-signin" id="adm-main">
   <div className="adm-signin-brand"><Flowmark className="adm-mark"/><strong>Flowly</strong><UsamLogo variant="nav" size={28}/><button className="adm-btn" onClick={toggleLang}>{lang?'EN':'عربي'}</button></div>
   <h1>{t('Team sign-in','دخول الفريق')}</h1>
   {session.sessionEnded&&<div className="adm-notice error" role="alert"><strong>{t('You are signed out.','تم تسجيل خروجك.')}</strong> {session.endReason==='session_idle'?t('You were signed out after 30 minutes without activity.','تم تسجيل خروجك بعد ٣٠ دقيقة بلا نشاط.'):session.endReason==='session_expired'?t('Your session reached its 8-hour limit.','وصلت جلستك إلى حدّها الأقصى، وهو ٨ ساعات.'):t('Your session ended.','انتهت جلستك.')}</div>}
   <form onSubmit={e=>void submit(e)}>
    <label className="adm-field">{t('Email','البريد الإلكتروني')}<input type="email" dir="ltr" autoComplete="username" value={email} onChange={e=>setEmail(e.target.value)} required/></label>
    <label className="adm-field">{t('Password','كلمة المرور')}<input type="password" dir="ltr" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required/></label>
    {needsCode&&<label className="adm-field">{t('Verification code (authenticator or recovery code)','رمز التحقق (من تطبيق المصادقة أو رمز استرداد)')}<input type="text" dir="ltr" inputMode="text" autoComplete="one-time-code" autoCapitalize="off" spellCheck={false} ref={codeBox} value={code} onChange={e=>setCode(e.target.value)}/></label>}
    <button className="adm-btn primary" disabled={busy}>{t('Sign in','تسجيل الدخول')}</button>
    <small>{t('No two-step verification yet? ','لم تفعّل التحقق بخطوتين بعد؟ ')}<a href="/account/mfa/enroll/">{t('Set it up here','فعّله من هنا')}</a>.</small>
   </form>
   <p className="adm-note">{t('Sign in with your named account. The shared admin token does not work here; it is only on the ','سجّل الدخول بحسابك الشخصي. رمز الإدارة المشترك لا يعمل هنا؛ هو متاح فقط في ')}<a href="/admin/classic">{t('classic console','الواجهة القديمة')}</a>.</p>
   {error&&<p role="alert" className="adm-fail">{error}</p>}
  </main>
 </div>;
}

// --- Command palette (Ctrl/Cmd+K): jump to a section or a request by reference. Keyboard only works. --------------------
function Palette({ctx,sections,close}:{ctx:Ctx;sections:Section[];close:()=>void}){
 const {t}=ctx;
 const [q,setQ]=useState(''),[index,setIndex]=useState(0);
 const box=useRef<HTMLDivElement>(null),input=useRef<HTMLInputElement>(null);
 const items=useMemo(()=>{
  const needle=q.trim().toLowerCase();
  const list:{key:string;label:string;href:string}[]=[];
  if(REFERENCE.test(q.trim()))list.push({key:'ref',label:t('Open request ','افتح الطلب ')+q.trim().toUpperCase(),href:'/admin/leads?ref='+encodeURIComponent(q.trim().toUpperCase())});
  sections.filter(s=>!needle||s.en.toLowerCase().includes(needle)||s.ar.includes(needle)).forEach(s=>list.push({key:s.id,label:t(s.en,s.ar),href:s.path}));
  return list;
 },[q,sections,ctx.lang]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{const before=document.activeElement as HTMLElement|null;input.current?.focus();const prev=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{document.body.style.overflow=prev;before?.focus?.();};},[]);
 useEffect(()=>setIndex(0),[q]);
 function onKey(e:React.KeyboardEvent){
  if(e.key==='Escape'){e.preventDefault();close();}
  else if(e.key==='ArrowDown'){e.preventDefault();setIndex(i=>Math.min(items.length-1,i+1));}
  else if(e.key==='ArrowUp'){e.preventDefault();setIndex(i=>Math.max(0,i-1));}
  else if(e.key==='Enter'&&items[index]){e.preventDefault();ctx.navigate(items[index].href);close();}
  else if(e.key==='Tab'){e.preventDefault();input.current?.focus();}// one focus stop: the box; the list is driven by the arrow keys
 }
 return <div className="adm-scrim-dialog" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)close();}}>
  <div className="adm-palette" role="dialog" aria-modal="true" aria-label={t('Command palette','لوحة الأوامر')} ref={box}>
   <input ref={input} onKeyDown={onKey} role="combobox" aria-expanded="true" aria-controls="adm-palette-list" aria-activedescendant={items[index]?'adm-opt-'+items[index].key:undefined} aria-label={t('Jump to a section, or type a request reference','انتقل إلى قسم، أو اكتب رقم طلب')} placeholder={t('Jump to… or FLW-20261104-ABCDEF12','انتقل إلى… أو FLW-20261104-ABCDEF12')} value={q} onChange={e=>setQ(e.target.value)} autoComplete="off" spellCheck={false}/>
   <ul id="adm-palette-list" role="listbox" aria-label={t('Results','النتائج')}>{items.map((it,i)=><li key={it.key} id={'adm-opt-'+it.key} role="option" tabIndex={-1} aria-selected={i===index} className={i===index?'on':''} onMouseEnter={()=>setIndex(i)} onKeyDown={()=>undefined} onClick={()=>{ctx.navigate(it.href);close();}}>{it.label}</li>)}{items.length===0&&<li role="presentation" className="adm-none">{t('No match.','لا نتيجة.')}</li>}</ul>
   <p className="adm-hint"><kbd>↑</kbd> <kbd>↓</kbd> {t('move','تنقّل')} · <kbd>Enter</kbd> {t('open','فتح')} · <kbd>Esc</kbd> {t('close','إغلاق')}</p>
  </div>
 </div>;
}
