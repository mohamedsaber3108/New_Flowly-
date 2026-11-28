'use client';
// Staff session for the web admin. Same rules as the old TeamConsole (FL-22): staff sign in with httpOnly cookies set
// by the server, so this code never sees a staff token and keeps nothing in browser storage. Only the old shared admin
// token, if the server still allows it, is held in memory. The server checks every call; nothing here is a guard.
import {useCallback,useEffect,useRef,useState} from 'react';

export type Role='owner'|'staff'|'viewer';
export type Me={email:string;role:Role};
export type SignInResult={ok:boolean;message?:string;needsCode?:boolean};
export type Authed=(url:string,init?:RequestInit)=>Promise<Response>;
const TEAM:Role[]=['owner','staff','viewer'];
// Messages the server sends in English that a team member can meet at sign-in (same table as the old console).
export const serverAr:Record<string,string>={'Invalid email or password.':'البريد أو كلمة المرور غير صحيحة.','This account is disabled.':'هذا الحساب معطّل.','Verify your email address before signing in.':'أكّد بريدك الإلكتروني قبل تسجيل الدخول.','Enter the verification code from your authenticator app, or a recovery code.':'أدخل رمز التحقق من تطبيق المصادقة، أو أحد رموز الاسترداد.','That verification code is not valid.':'رمز التحقق غير صحيح.','Too many failed sign-in attempts. Try again in 15 minutes.':'محاولات دخول فاشلة كثيرة. حاول بعد ١٥ دقيقة.','Two-factor authentication is required for team accounts. Set it up at /account/mfa/enroll/ first.':'التحقق بخطوتين مطلوب لحسابات الفريق. فعّله أولًا من رابط الإعداد.','Two-step verification is required for team accounts. Set it up at /account/mfa/enroll/ first.':'التحقق بخطوتين مطلوب لحسابات الفريق. فعّله أولًا من رابط الإعداد أدناه.','Too many requests. Please try again later.':'محاولات كثيرة. حاول لاحقًا.'};

const csrfToken=()=>document.cookie.split('; ').find(c=>c.startsWith('csrftoken='))?.slice('csrftoken='.length)||'';

export function useStaffSession(lang:number){
 const t=(en:string,ar:string)=>lang?ar:en;
 const bearer=useRef('');
 const [status,setStatus]=useState<'checking'|'in'|'out'>('checking');
 const [me,setMe]=useState<Me|null>(null);
 const [expiresAt,setExpiresAt]=useState(0),[now,setNow]=useState(0),[sessionEnded,setSessionEnded]=useState(false),[endReason,setEndReason]=useState('');
 const [sharedKey,setSharedKey]=useState(false);
 const expiresRef=useRef(0);useEffect(()=>{expiresRef.current=expiresAt;},[expiresAt]);

 const refreshSession=useCallback(async():Promise<boolean>=>{
  try{
   const rr=await fetch('/api/v1/auth/token/refresh/',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-CSRFToken':csrfToken()},body:'{}'});
   if(!rr.ok){try{const e=await rr.json() as {errors?:{code?:string}};setEndReason(e.errors?.code||'');}catch{/* no reason given */}return false;}
   const d=await rr.json() as {data?:{session_seconds?:number}};
   setExpiresAt(Date.now()+(d.data?.session_seconds||1800)*1000);setNow(Date.now());return true;
  }catch{return false;}
 },[]);
 const endSession=useCallback(()=>{setSessionEnded(true);setExpiresAt(0);setMe(null);setStatus('out');},[]);

 /** fetch with the session cookie (and the CSRF header on a change); on 401 the session is refreshed once and the call retried. */
 const authed:Authed=useCallback(async(url,init={})=>{
  const changes=(init.method||'GET').toUpperCase()!=='GET';
  const send=()=>fetch(url,{...init,credentials:'same-origin',headers:{...(init.headers as Record<string,string>||{}),...(bearer.current?{Authorization:'Bearer '+bearer.current}:{}),...(changes?{'X-CSRFToken':csrfToken()}:{})}});
  let r=await send();
  if(r.status===401&&!bearer.current){
   if(await refreshSession())r=await send();else if(expiresRef.current)endSession();
  }else if(r.ok&&!bearer.current&&expiresRef.current&&expiresRef.current-Date.now()<600000)void refreshSession();// activity keeps the session alive
  return r;
 },[refreshSession,endSession]);

 // Who is signed in (a cookie from an earlier visit counts). Role comes from the server; the shared token is an owner.
 const check=useCallback(async()=>{
  try{
   const r=await authed('/api/v1/users/me/');
   if(r.ok){
    const d=await r.json() as {data?:{email:string;role:Role}};
    if(d.data&&TEAM.includes(d.data.role)){setMe({email:d.data.email,role:d.data.role});setStatus('in');if(!bearer.current&&!expiresRef.current)void refreshSession();return;}
   }
  }catch{/* offline: treated as signed out, the sign-in form still works */}
  setMe(null);setStatus('out');
 },[authed,refreshSession]);
 useEffect(()=>{void check();},[]);// eslint-disable-line react-hooks/exhaustive-deps
 // The server says whether the old shared admin token is still allowed (a boolean only). Default: hidden.
 useEffect(()=>{fetch('/api/health').then(r=>r.ok?(r.json() as Promise<{sharedAdminToken?:boolean}>):null).then(d=>setSharedKey(d?.sharedAdminToken===true)).catch(()=>setSharedKey(false));},[]);
 // A notice 5 minutes before the session ends, and a clear message (with a way back in) once it has.
 useEffect(()=>{if(!expiresAt)return;const id=setInterval(()=>{const n=Date.now();setNow(n);if(n>=expiresAt)endSession();},15000);return()=>clearInterval(id);},[expiresAt,endSession]);
 const secondsLeft=expiresAt?Math.max(0,Math.round((expiresAt-now)/1000)):0;
 const expiring=expiresAt>0&&secondsLeft>0&&secondsLeft<=300;

 async function signIn(email:string,password:string,code:string):Promise<SignInResult>{
  try{
   const r=await fetch('/api/v1/auth/login/',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password,code:code.trim()})});
   const d=await r.json() as {data?:{session_seconds?:number;user:{email:string;role:Role}};message?:string;errors?:{code?:string}};
   if(!r.ok||!d.data){const needsCode=d.errors?.code==='mfa_required'||d.errors?.code==='mfa_invalid';const m=d.message||t('Sign-in failed.','تعذّر تسجيل الدخول.');return {ok:false,needsCode,message:lang?serverAr[m]||m:m};}
   if(!TEAM.includes(d.data.user.role))return {ok:false,message:t('This account does not have team access.','هذا الحساب ليس له صلاحية الفريق.')};
   bearer.current='';setExpiresAt(Date.now()+(d.data.session_seconds||1800)*1000);setNow(Date.now());setSessionEnded(false);
   setMe({email:d.data.user.email,role:d.data.user.role});setStatus('in');return {ok:true};
  }catch{return {ok:false,message:t('Sign-in failed.','تعذّر تسجيل الدخول.')};}
 }
 async function unlockWithToken(token:string):Promise<SignInResult>{
  bearer.current=token.trim();setExpiresAt(0);
  const r=await authed('/api/v1/admin/stats/');
  if(!r.ok){bearer.current='';return {ok:false,message:t('This token was not accepted.','لم يُقبل هذا الرمز.')};}
  setMe({email:'admin-token',role:'owner'});setStatus('in');setSessionEnded(false);return {ok:true};
 }
 async function signOut(){
  if(!bearer.current){try{await fetch('/api/v1/auth/logout/',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-CSRFToken':csrfToken()},body:'{}'});}catch{/* the cookies expire by themselves */}}
  bearer.current='';setExpiresAt(0);setSessionEnded(false);setMe(null);setStatus('out');
 }
 return {status,me,authed,signIn,unlockWithToken,signOut,refreshSession,sharedKey,sessionEnded,endReason,expiring,secondsLeft};
}
export type Session=ReturnType<typeof useStaffSession>;
