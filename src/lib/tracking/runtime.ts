import { TRACKING_PUSH_ENABLED } from "@/lib/cross-device-sync";
import { storageFailure } from "./failures";
import { recordOperationDecision, traceTrackingOperation } from "./operation-diagnostics";
import { AsyncLocalStorage } from "node:async_hooks";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createHash, randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { authContext } from "@/lib/auth/server";
import { AUTH_COOKIE } from "@/lib/auth/policy";
import { NATIVE_TRACKING_TOKEN, TRACKING_BACKEND_HEADER } from "@/lib/tracking-backend";
import { resolveGuestSession } from "./share";
import { ownerSession } from "@/lib/auth/session";

export type TrackingConfiguration = { url: string; key: string; ownerId: string; trusted?: boolean; invitationOrigin?: string };
export const trackingConfiguration = new AsyncLocalStorage<TrackingConfiguration | undefined>();
type RequestScope = { request: NextRequest; key: string; mutation: number; store?: Promise<TrackingStore | null>; connection?: Promise<TrackingConnection | null>; finish?: (response: Response) => Response };
export const trackingRequest = new AsyncLocalStorage<RequestScope>();
export class TrackingError extends Error {
  constructor(message: string, readonly status = 503, readonly code = "DEEPLOG_STORAGE_ERROR", readonly source?: string) { super(message); }
}
type Builder = ReturnType<ReturnType<SupabaseClient["from"]>["select"]>;
export type MetadataRow = { source_id:number; workspace_source_id:number; organization_id?:number; name:string; color?:string; active?:boolean; payload:Record<string,unknown> };
type Account = {toggl_user_id:number;timezone:string;profile:Record<string,unknown>;storage_enabled:boolean};
type EntryRow = {legacy_id:number;description:string;start_time:string;stop_time:string|null;duration_ms:number|null;project_source_id:number|null;task_source_id:number|null;workspace_source_id:number;user_source_id:number;billable:boolean|null;updated_at:string;deleted_at:string|null;revision:number;time_entry_tags:{tag_source_id:number;ordinal:number}[]};
export class TrackingStore {
  constructor(readonly config: TrackingConfiguration, readonly client: SupabaseClient, readonly account: Account) {}
  async rpc(name: string, args: Record<string, unknown> = {}) {
    const { data, error } = await this.client.rpc(name, { ...args, p_owner: this.config.ownerId });
    if (error) {
      const failure = storageFailure(error);
      const scope = trackingRequest.getStore();
      recordOperationDecision({ reason: "storage-rejected", storageOperation: name,
        status: failure.status, code: failure.code,
        ...(typeof error.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? { databaseCode: error.code } : {}) });
      console.warn("[deeplog-storage-failure]", JSON.stringify({ requestId: scope?.key, operation: name, status: failure.status, code: failure.code,
        ...(typeof error.code === "string" && /^[A-Z0-9]{5}$/.test(error.code) ? { databaseCode: error.code } : {}) }));
      throw new TrackingError(failure.message, failure.status, failure.code, "source" in failure && typeof failure.source === "string" ? failure.source : undefined);
    }
    return data;
  }
  async rows(table: string, query: (builder: Builder) => Builder = value => value) {
    const { data, error } = await query(this.client.from(table).select("*").eq("owner_id", this.config.ownerId));
    if (error) throw new TrackingError("DeepLog storage is temporarily unavailable.");
    return (data ?? []) as MetadataRow[];
  }
  async entries(query: (builder: Builder) => Builder = value => value) {
    const { data, error } = await query(this.client.from("time_entries").select("*,time_entry_tags(tag_source_id,ordinal)").eq("owner_id", this.config.ownerId).is("deleted_at", null));
    if (error) throw new TrackingError("DeepLog entries are temporarily unavailable.");
    return ((data ?? []) as unknown as EntryRow[]).map((entry) => ({
      id: entry.legacy_id, revision: String(entry.revision), description: entry.description, start: entry.start_time, stop: entry.stop_time,
      duration: entry.stop_time ? Math.floor((entry.duration_ms ?? 0) / 1000) : -Math.floor(Date.parse(entry.start_time) / 1000),
      duration_ms: entry.duration_ms, project_id: entry.project_source_id, pid: entry.project_source_id,
      task_id: entry.task_source_id, workspace_id: entry.workspace_source_id, wid: entry.workspace_source_id,
      user_id: entry.user_source_id, uid: entry.user_source_id, billable: entry.billable ?? false,
      at: entry.updated_at, server_deleted_at: entry.deleted_at,
      tag_ids: (entry.time_entry_tags ?? []).sort((a,b) => a.ordinal-b.ordinal).map((tag) => tag.tag_source_id),
    }));
  }
}
export type TrackingConnection = { config: TrackingConfiguration; client: SupabaseClient };
const clients = new Map<string, SupabaseClient>();
export function configuredTrackingClient(config: TrackingConfiguration) {
  const cacheKey=config.url+":"+config.ownerId+":"+createHash("sha256").update(config.key).digest("hex");
  let client=clients.get(cacheKey);
  if(!client){client=createClient(config.url,config.key,{auth:{persistSession:false,autoRefreshToken:false}});clients.set(cacheKey,client);}
  return client;
}
async function loadConnection(scope: RequestScope) {
  const config = trackingConfiguration.getStore() ?? (
    process.env.SUPABASE_URL && process.env.SUPABASE_SECRET_KEY && process.env.APP_OWNER_ID
      ? {url: process.env.SUPABASE_URL, key: process.env.SUPABASE_SECRET_KEY, ownerId: process.env.APP_OWNER_ID}
      : undefined);
  const requested = scope.request.headers.get(TRACKING_BACKEND_HEADER) ?? "auto";
  if (!["auto", "toggl", "deeplog"].includes(requested)) throw new TrackingError("Unknown tracking backend.", 400);
  const token = scope.request.headers.get("x-toggl-session-token");
  const hasTogglCredential = (!!token && token !== NATIVE_TRACKING_TOKEN) || !!scope.request.headers.get("x-toggl-api-key");
  if (!config?.trusted) {
    if (requested === "toggl") return null;
    if (!config) {
      if (requested === "deeplog" || token === NATIVE_TRACKING_TOKEN) throw new TrackingError("DeepLog storage is not configured.");
      return null;
    }
    const hasOwnerCookie = scope.request.cookies.getAll().some(({name}) => name === AUTH_COOKIE || name.startsWith(AUTH_COOKIE + "."));
    if (requested === "auto" && hasTogglCredential && !hasOwnerCookie) return null;
    if (requested === "auto" && !hasOwnerCookie && token !== NATIVE_TRACKING_TOKEN) return null;
    let auth:ReturnType<typeof authContext>;
    try { auth = authContext(scope.request); } catch { throw new TrackingError("DeepLog sign-in is unavailable."); }
    scope.finish = response => auth.finish(new NextResponse(response.body,{status:response.status,headers:response.headers}));
    const session = await ownerSession(() => auth.supabase.auth.getClaims(), auth.settings);
    if (session === "unavailable") throw new TrackingError("Sign-in could not be checked. Please try again.");
    if (session !== "authenticated") {
      if (requested === "auto" && token !== NATIVE_TRACKING_TOKEN) return null;
      throw new TrackingError("Sign in to DeepLog to access your saved history.", 401);
    }
    if (!["GET","HEAD"].includes(scope.request.method) && scope.request.headers.get("origin") !== auth.settings.origin) throw new TrackingError("Request origin is not allowed.",403);
  }
  if (!config) return null;
  return {config,client:configuredTrackingClient(config)};
}
export function trackingConnection(): Promise<TrackingConnection | null> {
  const scope=trackingRequest.getStore();
  return scope?(scope.connection??=loadConnection(scope)):Promise.resolve(null);
}
async function loadStore() {
  const connection=await trackingConnection();
  if(!connection)return null;
  const {config,client}=connection;
  const {data:account,error}=await client.from("tracking_accounts").select("*").eq("owner_id",config.ownerId).maybeSingle();
  if(error) throw new TrackingError("DeepLog storage is temporarily unavailable.");
  if(!account?.storage_enabled) throw new TrackingError("DeepLog storage is not active.");
  return new TrackingStore(config,client,account);
}
export function trackingStore():Promise<TrackingStore|null>{
  const scope=trackingRequest.getStore();
  return scope?(scope.store??=loadStore()):Promise.resolve(null);
}
export function trackingRoute<A extends unknown[]>(handler:(...args:A)=>Promise<Response>, options: { account?: boolean } = {}):(...args:A)=>Promise<Response> {
  return (async(...args:A)=>{
    const request=args[0] as NextRequest;
    if(trackingRequest.getStore())return handler(...args);
    request.headers.delete("x-deeplog-guest-handle");
    const handle = request.headers.get("x-toggl-session-token");
    if (handle?.startsWith("dl-session-")) {
      const token = resolveGuestSession(request, handle);
      if (!token) return Response.json({error:"Session expired. Reauthenticate.",isSessionExpired:true},{status:401});
      request.headers.set("x-deeplog-guest-handle", handle);
      request.headers.set("x-toggl-session-token", token);
    }
    const key=request.headers.get("x-deeplog-request-id")??request.headers.get("x-deeplog-sync-request-id");
    const scope:RequestScope={request,key:key&&/^[0-9a-f-]{36}$/i.test(key)?key:randomUUID(),mutation:0};
    return trackingRequest.run(scope,()=>traceTrackingOperation(request,scope.key,async()=>{
      try {
        const store = options.account === false ? (await trackingConnection(), null) : await trackingStore();
        let baseline: string | undefined;
        if (TRACKING_PUSH_ENABLED && store && request.method === "GET" && /^\/api\/time-entries(?:\/(?:search|context))?$/.test(request.nextUrl.pathname)) {
          // Capture BEFORE the list query. Writes during loading are then caught
          // by the first delta, even when the list uses a compatibility route.
          try {
            const result = await store.client.rpc("tracking_revision", { p_owner: store.config.ownerId });
            if (!result?.error && typeof result?.data === "string" && /^\d{1,18}$/.test(result.data)) baseline = result.data;
          } catch { /* Old deployments keep normal reads until migrations exist. */ }
        }
        const response = await handler(...args);
        if (store) response.headers.set("x-deeplog-storage", "supabase");
        if (baseline && response.ok) response.headers.set("x-deeplog-tracking-revision", baseline);
        return scope.finish ? scope.finish(response) : response;
      }
      catch(error){
        const status=error instanceof TrackingError?error.status:503;
        const response=Response.json({error:error instanceof TrackingError?error.message:"DeepLog storage is temporarily unavailable.",code:status===401?"DEEPLOG_SIGN_IN_REQUIRED":error instanceof TrackingError?error.code:"DEEPLOG_STORAGE_ERROR",isSessionExpired:false,...(error instanceof TrackingError && error.source ? {source:error.source} : {})},{status,headers:{"Cache-Control":"no-store"}});
        return scope.finish?scope.finish(response):response;
      }
    }));
  });
}
export async function trackingSession(){
  const store=await trackingStore();if(!store)return null;
  const workspaces=await store.rows("tracking_workspaces",q=>q.order("source_id").limit(1));
  const workspace=workspaces[0];if(!workspace || workspace.organization_id==null)throw new TrackingError("DeepLog workspace is unavailable.");
  return {sessionToken:"deeplog-storage",workspaceId:workspace.source_id,organizationId:workspace.organization_id,userId:store.account.toggl_user_id,profileTimeZone:store.account.timezone};
}
