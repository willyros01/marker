/* One-off, read-only check (Willy, 4 Dec 2026): the month by day, as Console would ask. Numbers only. */
const T = process.env.CLOUDFLARE_API_TOKEN;
const gql = async (query, variables = {}) => (await (await fetch("https://api.cloudflare.com/client/v4/graphql", { method: "POST",
  headers: { Authorization: `Bearer ${T}`, "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }) })).json());
const acc = (await (await fetch("https://api.cloudflare.com/client/v4/accounts", { headers: { Authorization: `Bearer ${T}` } })).json()).result[0].id;
const q = `query($a:String!,$d:Date!){viewer{accounts(filter:{accountTag:$a}){
  w: workersInvocationsAdaptive(limit:1000,filter:{date_geq:$d}){sum{requests errors}quantiles{cpuTimeP50 cpuTimeP99}dimensions{scriptName date}}
  ai: aiInferenceAdaptiveGroups(limit:1000,filter:{date_geq:$d}){count sum{totalNeurons}dimensions{date modelId}}}}}`;
const r = await gql(q, { a: acc, d: "2026-11-05" });
if (r.errors) console.log("errors:", JSON.stringify(r.errors).slice(0, 500));
const a = r.data?.viewer?.accounts?.[0] || {};
console.log("worker rows:", (a.w || []).length, JSON.stringify((a.w || []).slice(0, 4)));
console.log("ai rows:", JSON.stringify(a.ai || []).slice(0, 800));
