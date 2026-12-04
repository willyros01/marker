/* One-off, read-only check (Willy, 4 Dec 2026): can the existing Cloudflare key read
 * statistics, and does Cloudflare give the AI allowance in neurons? Prints numbers only. */
const T = process.env.CLOUDFLARE_API_TOKEN;
const gql = async (query, variables = {}) => {
  const r = await fetch("https://api.cloudflare.com/client/v4/graphql", { method: "POST",
    headers: { Authorization: `Bearer ${T}`, "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }) });
  return { status: r.status, body: await r.json() };
};
const acc = (await (await fetch("https://api.cloudflare.com/client/v4/accounts", { headers: { Authorization: `Bearer ${T}` } })).json()).result[0].id;
console.log("account found:", !!acc);
/* what the account offers about AI and Workers */
const types = await gql(`{ __type(name: "account") { fields { name } } }`);
const names = (types.body.data?.__type?.fields || []).map((f) => f.name).filter((n) => /^(ai|workersInvocations)/i.test(n));
console.log("datasets:", names.join(", ") || JSON.stringify(types.body.errors || types.body).slice(0, 300));
for (const n of names.filter((x) => /^ai/i.test(x))) {
  const t = await gql(`{ __type(name: "Account${n[0].toUpperCase()}${n.slice(1)}") { fields { name type { name ofType { name } } } } }`);
  const fs = (t.body.data?.__type?.fields || []).map((f) => f.name);
  console.log(`  ${n}: ${fs.join(", ")}`);
  const sum = fs.includes("sum") ? await gql(`{ __type(name: "Account${n[0].toUpperCase()}${n.slice(1)}Sum") { fields { name } } }`) : null;
  if (sum) console.log(`  ${n}.sum: ${(sum.body.data?.__type?.fields || []).map((f) => f.name).join(", ")}`);
}
const end = new Date(), start = new Date(end - 24 * 3600e3);
const w = await gql(`query($a:String!,$s:Time!,$e:Time!){viewer{accounts(filter:{accountTag:$a}){workersInvocationsAdaptive(limit:50,filter:{datetime_geq:$s,datetime_leq:$e}){sum{requests errors}dimensions{scriptName}}}}}`,
  { a: acc, s: start.toISOString(), e: end.toISOString() });
console.log("workers, last 24 h:", JSON.stringify(w.body.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive || w.body.errors).slice(0, 600));
