import { expect, vi } from 'vitest';

export const mockFetch = vi.fn<typeof fetch>();
let pending = 0;

export function resetNetwork() {
  pending = 0;
  mockFetch.mockReset();
  mockFetch.mockRejectedValue(new Error('Unexpected external request in test'));
  vi.stubGlobal('fetch', mockFetch);
}

export function assertNetworkDone() {
  expect(pending).toBe(0);
}

export function expectHttp(
  url: string | URL,
  status: number,
  body: unknown,
  options: {
    method?: string;
    headers?: Record<string, string>;
    requestBody?: unknown;
    /** The exact request body text. */
    requestText?: string;
    requestHeaders?: Record<string, string | null>;
  } = {},
) {
  pending++;
  mockFetch.mockImplementationOnce(async (input, init) => {
    const request = new Request(input, init);
    expect(request.url).toBe(url.toString());
    expect(request.method).toBe(options.method || 'POST');
    expect(request.redirect).toBe('manual');
    if (options.requestBody !== undefined)
      expect(await request.json()).toEqual(options.requestBody);
    if (options.requestText !== undefined) expect(await request.text()).toBe(options.requestText);
    for (const [name, value] of Object.entries(options.requestHeaders ?? {}))
      expect(request.headers.get(name)).toBe(value);
    pending--;
    return new Response(
      status === 204 ? null : typeof body === 'string' ? body : JSON.stringify(body),
      { status, headers: options.headers },
    );
  });
}
