import { appHeaders } from "./headers.ts";
import { parseIlinkJson } from "./json.ts";
import { BASE_INFO, type GetUpdatesResponse, type Session } from "./types.ts";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
export const DOWNLOAD_ATTEMPT_TIMEOUT_MS = 90_000;
export class IlinkClient {
  readonly baseUrl:string; private readonly token:string; private readonly fetch:FetchLike;
  constructor(session: Session, opts:{fetch?: FetchLike} = {}) {
    this.baseUrl = session.base_url.replace(/\/+$/, "");
    this.token = session.bot_token;
    this.fetch = opts.fetch ?? ((i, init) => fetch(i, init));
  }
  /**
   * One getupdates long-poll. A client-side timeout (server held the request
   * past timeoutMs + 10s) returns an empty response, like the official plugin.
   */
  async getUpdates(cursor: string, timeoutMs: number, signal?: AbortSignal): Promise<GetUpdatesResponse> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(new Error("poll timeout")), timeoutMs + 10_000);
    const onAbort = () => ctl.abort(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const resp = await this.fetch(`${this.baseUrl}/ilink/bot/getupdates`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...appHeaders(this.token) },
        body: JSON.stringify({ get_updates_buf: cursor, base_info: BASE_INFO }),
        signal: ctl.signal,
      });
      if (resp.status !== 200) throw new Error(`getupdates: status ${resp.status}`);
      return parseIlinkJson<GetUpdatesResponse>(await resp.text());
    } catch (err) {
      if (ctl.signal.aborted && !signal?.aborted) return {};
      throw err;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}
