import {redirect} from 'next/navigation';
export const dynamic='force-dynamic';
// /team moved to /admin (FLW-ADM-02). Old links keep working.
export default function TeamPage(){redirect('/admin');}
