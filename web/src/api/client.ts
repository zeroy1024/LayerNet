export const sessionExpired = 'layernet-login'
// Ignore delayed auth failures from a previous login. A request may still
// reject for its caller, but it must not clear a newer session's query cache.
let generation = 0
export const sessionGeneration = () => generation
export function expireSession(owner = generation) {
  if (owner !== generation) return
  generation++
  window.dispatchEvent(new Event(sessionExpired))
}

let clockOffsetMs = 0

export const serverNowMs = () => Date.now() + clockOffsetMs
export const serverNowSec = () => serverNowMs() / 1000

export function syncServerClock(response: Response) {
  const raw = response.headers.get('x-layernet-time')
  const parsed = raw ? Number(raw) : NaN
  const serverMs = Number.isFinite(parsed) && parsed > 0
    ? parsed
    : Date.parse(response.headers.get('date') ?? '')
  if (Number.isFinite(serverMs) && serverMs > 0) {
    clockOffsetMs = serverMs - Date.now()
  }
}

// Queries may stop a read. A submitted mutation has its own server-side
// lifecycle and must not be cancelled when its caller unmounts.
export function read<T>(path: string, signal?: AbortSignal) {
  return send<T>(path, 'GET', undefined, 15_000, signal)
}

export function request<T>(path: string, method = 'GET', body?: unknown, timeout = 15_000) {
  return send<T>(path, method, body, timeout)
}

async function send<T>(path: string, method: string, body: unknown, timeout: number, signal?: AbortSignal): Promise<T> {
  const owner = generation
  const response = await fetch('/api/v1' + path, {
    method,
    cache: 'no-store',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-LayerNet': '1' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
  })
  syncServerClock(response)
  if (response.status === 401 && path !== '/login') expireSession(owner)
  if (response.status === 204) return undefined as T
  const json = await response.json().catch(() => null)
  if (!response.ok) throw new Error(json?.error || `控制面请求失败（HTTP ${response.status}）`)
  if (!json) throw new Error('控制面没有返回有效的 JSON 数据。')
  if (path === '/login' && method === 'POST') generation++
  return json as T
}

export function message(error: unknown) {
  if (error instanceof TypeError) return '无法连接本地控制面，请确认 LayerNet 服务正在运行。'
  if (error instanceof DOMException && error.name === 'TimeoutError')
    return '请求超时。请刷新并确认当前数据后再操作。'
  return error instanceof Error ? error.message : '操作未完成，请稍后重试。'
}
