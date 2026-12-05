// Words the admin sections share. Arabic wording should be checked by a native reader.
export const statuses:[string,string][]=[['pending_review','Pending review'],['in_review','In review'],['needs_information','Needs information'],['proposal_preparing','Proposal preparing'],['proposal_sent','Proposal sent'],['confirmed','Confirmed'],['completed','Completed'],['declined','Declined'],['canceled','Canceled']];
export const statusAr:Record<string,string>={pending_review:'بانتظار المراجعة',in_review:'قيد المراجعة',needs_information:'نحتاج معلومات',proposal_preparing:'جارٍ إعداد العرض',proposal_sent:'تم إرسال العرض',confirmed:'مؤكد',completed:'مكتمل',declined:'تعذّر التنفيذ',canceled:'ملغي'};
export const quoteAr:Record<string,string>={none:'بلا عرض',sent:'أُرسل عرض',accepted:'عرض مقبول',lost:'عرض خاسر'};
export const roleAr:Record<string,string>={owner:'مالك',staff:'فريق',viewer:'مشاهد'};
export const stageLabel=(lang:number,value:string,label:string)=>lang?statusAr[value]||quoteAr[value]||label:label;
