'use server';
import { createClient } from '@/lib/supabase/server';
import { organizationFetch } from '@/lib/organization-api';
export async function exportTranscript(sessionId:string){
 const {data:{session}}=await (await createClient()).auth.getSession();
 const res=await organizationFetch((process.env.NEXT_PUBLIC_API_URL||'http://localhost:3002')+'/v1/dashboard/conversations/'+encodeURIComponent(sessionId)+'/export',{method:'POST',headers:{Authorization:'Bearer '+session?.access_token}});
 if(!res.ok)throw new Error('Transcript access denied');
 const {export:data}=await res.json();
 const cell=(value:string)=>'"'+String(value).replace(/^[=+@-]/,"'$&").replaceAll('"','""')+'"';
 return 'Timestamp,Role,Content\n'+data.messages.map((m:any)=>[m.timestamp,m.role,m.content].map(cell).join(',')).join('\n');
}
