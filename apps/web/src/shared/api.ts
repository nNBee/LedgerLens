export async function readJson<T>(path: string): Promise<T> {
  return readJsonWithSignal<T>(path);
}

export class HttpError extends Error {
  constructor(readonly status: number) { super(`Request failed: ${status}`); }
}

export async function readJsonWithSignal<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { headers: { accept: "application/json" }, signal });
  if (!response.ok) throw new HttpError(response.status);
  return await response.json() as T;
}
