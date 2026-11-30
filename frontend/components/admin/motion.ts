'use client';
// Motion helpers for the admin. Durations come from the USAM kit tokens (--usam-motion-*), never from numbers here.
// Under prefers-reduced-motion the tokens are ~0 and these helpers also skip the animation, so nothing moves.
import {useEffect,useState} from 'react';

export const reducedMotion=()=>typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A duration token in milliseconds (the token is "600ms" or "0.6s"). */
export function tokenMs(name:string,fallback=600):number{
 if(typeof document==='undefined')return fallback;
 const v=getComputedStyle(document.documentElement).getPropertyValue(name).trim();
 const n=parseFloat(v);
 if(!Number.isFinite(n))return fallback;
 return /ms$/.test(v)?n:/s$/.test(v)?n*1000:n;
}

/** Counts a number up from its previous value to `target` over the chart-draw token. No animation under reduced motion. */
export function useTick(target:number|null|undefined):number|null{
 // Start at 0 when it will count up, so the final number never flashes first.
 const [shown,setShown]=useState<number|null>(target===null||target===undefined?null:reducedMotion()?target:0);
 useEffect(()=>{
  if(target===null||target===undefined){setShown(null);return;}
  const ms=reducedMotion()?0:tokenMs('--usam-motion-duration-chart-draw');
  if(ms<=1){setShown(target);return;}
  // A whole number ticks in whole numbers; one decimal only when the API value has decimals.
  const scale=Number.isInteger(target)?1:10;
  let frame=0;const from=0,start=performance.now();
  const step=(now:number)=>{const k=Math.min(1,(now-start)/ms);setShown(k>=1?target:Math.round((from+(target-from)*(1-Math.pow(1-k,3)))*scale)/scale);if(k<1)frame=requestAnimationFrame(step);};
  frame=requestAnimationFrame(step);
  return()=>cancelAnimationFrame(frame);
 },[target]);
 return shown;
}
