import {handle} from '../../lib/runtime.mjs';
export async function handlePages(request,env){
 if(new URL(request.url).pathname==='/api/waitlist/vision-config'){
  const disabled=()=>Response.json({enabled:false},{headers:{'Cache-Control':'no-store'}});
  if(request.method!=='GET')return new Response('',{status:405});
  if(env.WAITLIST_VISION_ENABLED!=='true')return disabled();
  try{
   const url=new URL(env.WAITLIST_VISION_CORE_ORIGIN);
   if(url.protocol!=='https:'||url.origin!==env.WAITLIST_VISION_CORE_ORIGIN||url.hostname.endsWith('.invalid'))return disabled();
   return Response.json({enabled:true,core_origin:url.origin},{headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
  }catch{return disabled();}
 }
 return handle(request,env);
}
export default {fetch(request,env){return new URL(request.url).pathname.startsWith('/api/waitlist/')?handlePages(request,env):env.ASSETS.fetch(request);}};
