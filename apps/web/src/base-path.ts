/** The Vite base is the deployment prefix, including its trailing slash. */
const environment = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env;
export const APP_BASE_PATH = normalizeBasePath(environment?.BASE_URL);

export function normalizeBasePath(value: string | undefined): string {
  if (!value || value === "/") return "/";
  const withLeadingSlash = value.startsWith("/") ? value : `/${value}`;
  return `${withLeadingSlash.replace(/\/+$/, "")}/`;
}

export function withAppBase(path: string): string {
  if (!path.startsWith("/") || APP_BASE_PATH === "/") return path;
  return `${APP_BASE_PATH.slice(0, -1)}${path}`;
}

export function stripAppBase(path: string): string {
  if (APP_BASE_PATH === "/") return path;
  return path === APP_BASE_PATH.slice(0, -1) ? "/"
    : path.startsWith(APP_BASE_PATH) ? path.slice(APP_BASE_PATH.length - 1) : path;
}

/** A subpath service worker cannot control a page opened at the origin root. */
export function canonicalAppUrl(href:string,base=APP_BASE_PATH):string|null {
  const normalized=normalizeBasePath(base),url=new URL(href);
  if(normalized==='/'||url.pathname.startsWith(normalized))return null;
  url.pathname=url.pathname===normalized.slice(0,-1)?normalized:normalized+url.pathname.replace(/^\//,'');
  return url.href;
}
