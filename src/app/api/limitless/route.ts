export const dynamic = "force-dynamic";
const retired = () => Response.json({ error: "This integration has been retired. Sign in to DeepLog to use your archive." }, { status: 410, headers: { "Cache-Control": "no-store" } });
export const GET = retired;
export const POST = retired;
