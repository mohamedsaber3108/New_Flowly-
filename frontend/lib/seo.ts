import {services,industries,insights,groups} from './catalog';
export function sitePaths(){return ['/', '/services','/industries','/government','/about','/approach','/engagement','/insights',...services.map(s=>'/services/'+s.id),...industries.map(i=>'/industries/'+i.slug),...insights.map(a=>'/insights/'+a.slug)];}
export function sitemapXml(origin:string){const base=origin.replace(/\/$/,'');return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+sitePaths().map(p=>'  <url><loc>'+base+p+'</loc></url>').join('\n')+'\n</urlset>';}
export function robotsText(origin:string){return `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /team\nDisallow: /status\nDisallow: /contact\nDisallow: /consultation\nDisallow: /start\nDisallow: /privacy\nDisallow: /terms\nSitemap: ${origin.replace(/\/$/,'')}/sitemap.xml\n`;}

// --- FLW-NEW-03: the head of each public page, written into the first HTML at build time (portable/prerender.ts) ---
// English only: the site has one URL per page and the language is a browser setting, so there is no Arabic URL to
// point hreflang at yet (owner decision, see the PR body). The texts are the pages' own English headings and intros.
export const SITE_NAME='Flowly';
export const DEFAULT_TITLE='Flowly — Intelligence in motion';
export const DEFAULT_DESCRIPTION='Flowly connects AI, software and automation around your business. Explore AI ERP, private AI, digital government and connected solutions.';
const LOGO='/favicon.svg'; // Flowly's own symbol (brand/Flowly-Brand-Identity.html: "the symbol alone for the favicon")
const BASE_PAGES:Record<string,{title:string;description:string}>={
 '/':{title:DEFAULT_TITLE,description:DEFAULT_DESCRIPTION},
 '/services':{title:'All solutions — Flowly',description:'Explore connected services across intelligence, operations, growth and digital experiences. Build a focused solution—or connect the whole picture.'},
 '/industries':{title:'Industries — Flowly',description:'Your workflows are specific. Your technology should fit them. Explore a starting point for your sector.'},
 '/government':{title:'Government and public services — Flowly',description:'Digital experiences and institutional intelligence designed around service delivery, data boundaries and accountable operations.'},
 '/about':{title:'About Flowly',description:'Flowly brings AI, open-source systems, custom software and automation together to solve real business challenges. We start with how you work, then build what helps you move forward.'},
 '/approach':{title:'How we work — Flowly',description:'We connect business understanding with engineering and operations. Clear scope, working iterations and a plan beyond launch.'},
 '/engagement':{title:'Ways to work together — Flowly',description:'A focused implementation, a connected transformation or a platform under your brand. Every proposal starts with your scope.'},
 '/insights':{title:'Flowly journal',description:'Practical perspectives on intelligence, connected systems and building useful technology.'},
};
export type PageMeta={path:string;title:string;description:string;jsonLd:Record<string,unknown>[]};
const abs=(origin:string,p:string)=>(origin?origin.replace(/\/$/,''):'')+p;
/** The Organization: only what the site already shows (name, web address, logo). No phone, address, ratings or prices. */
export function organizationLd(origin:string):Record<string,unknown>{
 return {'@context':'https://schema.org','@type':'Organization','@id':abs(origin,'/#organization'),name:SITE_NAME,url:abs(origin,'/'),logo:abs(origin,LOGO),description:DEFAULT_DESCRIPTION};
}
/** The meta of one public path, or null when it is not a listed page. A service page also gets a Service block. */
export function pageMeta(path:string,origin:string):PageMeta|null{
 const org={'@type':'Organization','@id':abs(origin,'/#organization'),name:SITE_NAME,url:abs(origin,'/')};
 if(BASE_PAGES[path])return {path,...BASE_PAGES[path],jsonLd:[organizationLd(origin)]};
 let m=/^\/services\/([^/]+)$/.exec(path);
 if(m){const s=services.find(x=>x.id===m![1]);if(!s)return null;const g=groups.find(x=>x.id===s.group);
  // Sold by quote: no offers, prices, ratings or reviews. No areaServed: the catalogue has none.
  return {path,title:`${s.name[0]} — Flowly`,description:s.desc[0],jsonLd:[organizationLd(origin),{'@context':'https://schema.org','@type':'Service',name:s.name[0],description:s.desc[0],url:abs(origin,path),provider:org,...(g?{category:g.name[0]}:{})}]};}
 m=/^\/industries\/([^/]+)$/.exec(path);
 if(m){const i=industries.find(x=>x.slug===m![1]);if(!i)return null;return {path,title:`${i.name[0]} — Flowly`,description:i.desc[0],jsonLd:[organizationLd(origin)]};}
 m=/^\/insights\/([^/]+)$/.exec(path);
 if(m){const a=insights.find(x=>x.slug===m![1]);if(!a)return null;return {path,title:`${a.title[0]} — Flowly`,description:a.desc[0],jsonLd:[organizationLd(origin)]};}
 return null;
}
