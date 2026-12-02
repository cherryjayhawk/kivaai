import { getOrganizations } from '@/lib/organizations';
import { organizationFetch } from '@/lib/organization-api';
import { createClient } from '@/lib/supabase/server';
import { TeamPanel } from '@/components/dashboard/settings/team-panel';
import { redirect } from 'next/navigation';
export default async function TeamPage(){
 const {current,userId,permissionCatalog}=await getOrganizations();
 if(!current)redirect('/organizations');
 if(!current.permissions.includes('*')&&!current.permissions.includes('team.read'))return null;
 const {data:{session}}=await (await createClient()).auth.getSession();
 const res=await organizationFetch((process.env.NEXT_PUBLIC_API_URL||'http://localhost:3002')+'/v1/organizations/current/team',{headers:{Authorization:'Bearer '+session?.access_token}});
 if(!res.ok)throw new Error('Unable to load organization members');
 const data=await res.json();
 return <TeamPanel {...data} organization={current} userId={userId} permissionCatalog={permissionCatalog}/>;
}
