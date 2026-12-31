const requestTimeoutMs = 3000;
const defaultApiUrl = "http://localhost:8080";

const apiUrl = () => (process.env.API_URL || defaultApiUrl).replace(/\/+$/, "");
const secret = () => process.env.BOT_RESULTS_SECRET;

/** How hard a report is chased: tests shorten the delay. */
export const retry = { attempts: 6, baseDelayMs: 1000, maxDelayMs: 30000 };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface Delivery<T> {
  /** go-server's path, "/rounds". */
  path: string;
  /** What the log lines start with. */
  label: string;
  body: object;
  /** Reads go-server's answer; a failure here counts as a failed try. */
  read: (response: Response) => Promise<T>;
  /** Told of a status that isn't a success. Returning true drops the report without a word. */
  drop?: (status: number) => boolean;
}

/**
 * Posts a report to go-server with the secret the two servers share, retrying
 * with backoff while go-server is unreachable or failing: only for a report
 * whose id makes a repeat safe. Never throws. Resolves with go-server's
 * answer, or undefined once it gives up (or has no secret to send).
 */
export async function deliver<T>({ path, label, body, read, drop }: Delivery<T>): Promise<T | undefined> {
  const token = secret();
  if (!token) return undefined;
  for (let attempt = 1; attempt <= retry.attempts; attempt++) {
    let retryable = true;
    try {
      const response = await fetch(`${apiUrl()}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(requestTimeoutMs)
      });
      if (response.ok) return await read(response);
      if (drop?.(response.status)) return undefined;
      // A refused report won't be accepted on a second try, only a busy or broken server might.
      retryable = response.status >= 500 || response.status === 429;
      console.error(`[${label}] go-server answered ${response.status} for`, body);
    } catch (error) {
      console.error(`[${label}] report failed for`, body, error);
    }
    if (!retryable || attempt === retry.attempts) break;
    await sleep(Math.min(retry.maxDelayMs, retry.baseDelayMs * 2 ** (attempt - 1)));
  }
  console.error(`[${label}] gave up on`, body);
  return undefined;
}
