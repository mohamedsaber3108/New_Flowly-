'use client';
// One bar chart (recharts). Loaded on demand from kpi.tsx so the sign-in page does not carry the chart library.
// Draw-in time is the kit token --usam-motion-duration-chart-draw; no animation under reduced motion.
import React from 'react';
import {Bar,BarChart,CartesianGrid,ResponsiveContainer,Tooltip,XAxis,YAxis} from 'recharts';

export type Point={name:string;value:number|null};
export default function KpiChart({data,label,rtl,animate,ms,unit}:{data:Point[];label:string;rtl:boolean;animate:boolean;ms:number;unit?:string}){
 return <div className="adm-chart" role="img" aria-label={label}>
  <ResponsiveContainer width="100%" height={200}>
   <BarChart data={data} margin={{top:8,right:8,bottom:0,left:0}}>
    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--line)"/>
    <XAxis dataKey="name" reversed={rtl} tick={{fontSize:11}} interval={0}/>
    <YAxis orientation={rtl?'right':'left'} allowDecimals={false} tick={{fontSize:11}} unit={unit} width={40}/>
    <Tooltip formatter={(v)=>unit&&v!==null&&v!==undefined?String(v)+unit:v}/>
    <Bar dataKey="value" fill="var(--accent)" radius={[4,4,0,0]} isAnimationActive={animate} animationDuration={ms}/>
   </BarChart>
  </ResponsiveContainer>
 </div>;
}
