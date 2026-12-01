// Test-only preload. Intercepts external requests inside the disposable test process.
const fs=require("node:fs");
const original=global.fetch;
global.fetch=async(url,opts={})=>{
  const u=new URL(url);
  if(u.origin==="https://unit-teams.example.test"){fs.appendFileSync(process.env.MOCK_GRAPH_FIXTURE+".cards",opts.body+"\n");return new Response(null,{status:202});}
  if(u.hostname==="login.microsoftonline.com")return Response.json({access_token:"test-only",expires_in:3600});
  if(u.hostname!=="graph.microsoft.com")return original(url,opts);
  if(opts.headers.Authorization!=="Bearer test-only")return new Response(null,{status:401});
  if(u.pathname.endsWith("/sendMail")&&opts.method==="POST"){fs.appendFileSync(process.env.MOCK_GRAPH_FIXTURE+".mail",opts.body+"\n");return new Response(null,{status:202});}
  const f=JSON.parse(fs.readFileSync(process.env.MOCK_GRAPH_FIXTURE,"utf8"));
  const att=u.pathname.match(/\/messages\/([^/]+)\/attachments$/);
  if(att)return Response.json({value:(f.attachments||{})[decodeURIComponent(att[1])]||[]});
  if(f.fail)return new Response(null,{status:503});
  const which=u.searchParams.get("testPage");
  const mb=decodeURIComponent((u.pathname.match(/\/users\/([^/]+)\//)||[])[1]||"").toLowerCase();
  const response={value:which?f.second:(f.byMailbox&&f.byMailbox[mb])||f.first};
  if(!which&&f.second?.length)response["@odata.nextLink"]="https://graph.microsoft.com/v1.0/test?testPage=2";
  return Response.json(response);
};
